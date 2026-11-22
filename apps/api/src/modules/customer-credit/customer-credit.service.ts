import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

// CRD-01a (Owner decisions 2026-11-22: CR-01 term per customer, CR-03 overdue grace 7 days,
// CR-04 the Owner sets credit directly; Lock API customer-credit-profiles; Lock Database
// customer_credit_profiles; BR-03.08 exposure, BR-05.05 credit gate). One profile per customer.
// Exposure is always computed from receivable_ledger; exposure_cache is never a source of truth.

type Trx = Transaction<DatabaseSchema>;
export const OVERDUE_GRACE_DAYS = 7;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const money = z
  .string()
  .regex(/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/u, 'Nominal rupiah tanpa tanda minus')
  .transform((v) => {
    const [whole, frac = ''] = v.split('.');
    return `${whole}.${frac.padEnd(2, '0')}`;
  });
const term = z.number().int().min(0).max(365);
const version = z.number().int().positive().max(2147483646);

export const creditCreateSchema = z
  .object({ customer_id: uuid, credit_limit: money, payment_term_days: term })
  .strict();
export const creditUpdateSchema = z
  .object({
    expected_version: version,
    credit_limit: money,
    payment_term_days: term,
    // Reactivating a stopped profile is an explicit, versioned choice.
    credit_status: z.literal('ACTIVE').optional(),
  })
  .strict();
export const creditDeactivateSchema = z
  .object({ expected_version: version, reason: z.string().trim().min(3).max(500) })
  .strict();
export const creditListQuery = z
  .object({
    customer_id: uuid.optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export type CreditProfile = {
  id: string;
  customer_id: string;
  customer_no: string;
  customer_name: string;
  credit_limit: string;
  payment_term_days: number;
  credit_status: 'ACTIVE' | 'INACTIVE';
  version_no: number;
  updated_at: string;
  exposure: {
    outstanding: string;
    available: string;
    overdue_invoices: number;
    overdue_amount: string;
    grace_days: number;
  };
  /** True only when the profile allows a new credit sale right now (before the per-sale check). */
  credit_allowed: boolean;
};

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

@Injectable()
export class CustomerCreditService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext, permission: string) {
    const session = await sql<{ id: string }>`SELECT s.id FROM user_sessions s
      JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
      WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
        AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
        AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
      FOR SHARE OF s,u`.execute(trx);
    if (!session.rows[0]) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    // Customers are a company-wide master: managing their credit needs company scope; reading
    // works from any allowed workplace of the company.
    const scopes = await this.access.scopes(actor, trx);
    if (
      permission !== 'finance.customer_credit.read' &&
      !this.access.isContextAllowed(scopes, actor.companyId)
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
  }

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '23505' && e.constraint?.includes('customer_id'))
          throw new AppError(409, 'CONFLICT', 'Pelanggan ini sudah punya profil kredit.', false, [
            { field: 'customer_id', code: 'ALREADY_EXISTS', message: 'Ubah profil yang ada.' },
          ]);
        if (e.code === '55P03' || e.code === '40P01' || e.code === '40001')
          throw new AppError(409, 'STATE_CONFLICT', 'Data sedang dipakai; coba lagi.', true);
        throw error;
      }
    }
  }

  /** Canonical exposure of one customer now (BR-03.08) and invoices overdue beyond the grace. */
  async exposure(trx: Trx, companyId: string, customerId: string) {
    const row = (
      await sql<{
        outstanding: string;
        overdue_invoices: number;
        overdue_amount: string;
      }>`WITH balances AS (
          SELECT r.sales_invoice_id,sum(r.amount_delta) balance FROM receivable_ledger r
          WHERE r.company_id=${companyId} AND r.customer_id=${customerId}::uuid
          GROUP BY r.sales_invoice_id)
        SELECT coalesce((SELECT sum(amount_delta) FROM receivable_ledger
            WHERE company_id=${companyId} AND customer_id=${customerId}::uuid),0)::numeric(19,2)::text outstanding,
          count(*) FILTER (WHERE b.balance>0)::int overdue_invoices,
          coalesce(sum(b.balance) FILTER (WHERE b.balance>0),0)::numeric(19,2)::text overdue_amount
        FROM balances b JOIN sales_invoices i ON i.company_id=${companyId} AND i.id=b.sales_invoice_id
        WHERE i.status IN ('POSTED','LOCKED')
          AND i.due_date < (clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date - ${OVERDUE_GRACE_DAYS}::int`.execute(
        trx,
      )
    ).rows[0]!;
    return { ...row, grace_days: OVERDUE_GRACE_DAYS };
  }

  private async row(
    trx: Trx,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<CreditProfile> {
    const found = (
      await sql<{
        id: string;
        customer_id: string;
        customer_no: string;
        customer_name: string;
        credit_limit: string;
        payment_term_days: number;
        credit_status: 'ACTIVE' | 'INACTIVE';
        version_no: number;
        updated_at: Date;
      }>`SELECT p.id,p.customer_id,c.customer_no,c.name customer_name,p.credit_limit::text,
          p.payment_term_days,p.credit_status,p.version_no,p.updated_at
        FROM customer_credit_profiles p JOIN customers c ON c.company_id=p.company_id AND c.id=p.customer_id
        WHERE p.company_id=${actor.companyId} AND p.id=${id}::uuid ${lock ? sql`FOR UPDATE OF p` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!found) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Profil kredit tidak ditemukan.');
    return this.view(trx, actor.companyId, found);
  }

  private async view(
    trx: Trx,
    companyId: string,
    p: Omit<CreditProfile, 'exposure' | 'credit_allowed' | 'updated_at'> & { updated_at: unknown },
  ): Promise<CreditProfile> {
    const e = await this.exposure(trx, companyId, p.customer_id);
    const cents = (v: string) => BigInt(v.replace('.', ''));
    const available = cents(p.credit_limit) - cents(e.outstanding);
    const fmt = (v: bigint) => {
      const n = v < 0n ? -v : v;
      return `${v < 0n ? '-' : ''}${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
    };
    return {
      id: p.id,
      customer_id: p.customer_id,
      customer_no: p.customer_no,
      customer_name: p.customer_name,
      credit_limit: p.credit_limit,
      payment_term_days: p.payment_term_days,
      credit_status: p.credit_status,
      version_no: p.version_no,
      updated_at: iso(p.updated_at),
      exposure: {
        outstanding: e.outstanding,
        available: fmt(available),
        overdue_invoices: e.overdue_invoices,
        overdue_amount: e.overdue_amount,
        grace_days: e.grace_days,
      },
      credit_allowed:
        p.credit_status === 'ACTIVE' &&
        p.payment_term_days > 0 &&
        cents(p.credit_limit) > 0n &&
        e.overdue_invoices === 0,
    };
  }

  async list(actor: ActorContext, rawQuery: unknown) {
    const query = creditListQuery.parse(rawQuery ?? {});
    return this.transaction(async (trx) => {
      await this.authority(trx, actor, 'finance.customer_credit.read');
      const rows = (
        await sql<{
          id: string;
          customer_id: string;
          customer_no: string;
          customer_name: string;
          credit_limit: string;
          payment_term_days: number;
          credit_status: 'ACTIVE' | 'INACTIVE';
          version_no: number;
          updated_at: Date;
        }>`SELECT p.id,p.customer_id,c.customer_no,c.name customer_name,p.credit_limit::text,
            p.payment_term_days,p.credit_status,p.version_no,p.updated_at
          FROM customer_credit_profiles p JOIN customers c ON c.company_id=p.company_id AND c.id=p.customer_id
          WHERE p.company_id=${actor.companyId}
            ${query.customer_id ? sql`AND p.customer_id=${query.customer_id}::uuid` : sql``}
            ${query.status ? sql`AND p.credit_status=${query.status}` : sql``}
          ORDER BY c.name,p.id LIMIT ${query.page_size}`.execute(trx)
      ).rows;
      const out: CreditProfile[] = [];
      for (const r of rows) out.push(await this.view(trx, actor.companyId, r));
      return out;
    });
  }

  async read(actor: ActorContext, id: string) {
    const profileId = uuid.parse(id);
    return this.transaction(async (trx) => {
      await this.authority(trx, actor, 'finance.customer_credit.read');
      return this.row(trx, actor, profileId);
    });
  }

  private async command(
    actor: ActorContext,
    key: string,
    permission: string,
    fingerprint: unknown,
    work: (
      trx: Trx,
    ) => Promise<{ result: CreditProfile; action: string; before: JsonValue | null }>,
    status: number,
  ): Promise<CreditProfile> {
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      await this.authority(trx, actor, permission);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: permission,
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, fingerprint }),
      });
      if (claim.replay) {
        if (claim.resourceType !== 'customer_credit_profile' || !claim.resourceId)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada permintaan lain.');
        return this.row(trx, actor, claim.resourceId);
      }
      const { result, action, before } = await work(trx);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action,
        entityType: 'customer_credit_profile',
        entityId: result.id,
        requestId: actor.requestId,
        before,
        after: json({
          customer_id: result.customer_id,
          credit_limit: result.credit_limit,
          payment_term_days: result.payment_term_days,
          credit_status: result.credit_status,
          version_no: result.version_no,
        }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'customer_credit_profile',
        aggregateId: result.id,
        eventType: action,
        requestId: actor.requestId,
        payload: {
          resource_id: result.id,
          customer_id: result.customer_id,
          version_no: result.version_no,
          credit_status: result.credit_status,
        },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: status,
        responseJson: json(result),
        resourceType: 'customer_credit_profile',
        resourceId: result.id,
      });
      return result;
    });
  }

  create(actor: ActorContext, key: string, body: unknown) {
    const input = creditCreateSchema.parse(body);
    return this.command(
      actor,
      key,
      'finance.customer_credit.create',
      input,
      async (trx) => {
        const customer = await sql`SELECT id FROM customers WHERE company_id=${actor.companyId}
          AND id=${input.customer_id}::uuid AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        );
        if (!customer.rows.length)
          throw AppError.validation(
            'customer_id',
            'NOT_AVAILABLE',
            'Pelanggan tidak aktif atau tidak ada.',
          );
        const id = randomUUID();
        await sql`INSERT INTO customer_credit_profiles(id,company_id,customer_id,credit_limit,payment_term_days,
            credit_status,created_by,updated_by)
          VALUES(${id},${actor.companyId},${input.customer_id}::uuid,${input.credit_limit}::numeric,
            ${input.payment_term_days},'ACTIVE',${actor.userId},${actor.userId})`.execute(trx);
        return {
          result: await this.row(trx, actor, id),
          action: 'finance.customer_credit.created',
          before: null,
        };
      },
      201,
    );
  }

  update(actor: ActorContext, key: string, id: string, body: unknown) {
    const profileId = uuid.parse(id),
      input = creditUpdateSchema.parse(body);
    return this.command(
      actor,
      key,
      'finance.customer_credit.update',
      { profileId, input },
      async (trx) => {
        const current = await this.row(trx, actor, profileId, true);
        if (current.version_no !== input.expected_version)
          throw new AppError(409, 'VERSION_CONFLICT', 'Profil kredit berubah; muat ulang.');
        if (current.credit_status === 'INACTIVE' && input.credit_status !== 'ACTIVE')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Profil kredit ini sudah dihentikan; aktifkan lagi bila ingin mengubahnya.',
          );
        await sql`UPDATE customer_credit_profiles SET credit_limit=${input.credit_limit}::numeric,
            payment_term_days=${input.payment_term_days},credit_status='ACTIVE',version_no=version_no+1,
            updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${profileId}::uuid`.execute(trx);
        return {
          result: await this.row(trx, actor, profileId),
          action: 'finance.customer_credit.updated',
          before: json({
            credit_limit: current.credit_limit,
            payment_term_days: current.payment_term_days,
            credit_status: current.credit_status,
            version_no: current.version_no,
          }),
        };
      },
      200,
    );
  }

  deactivate(actor: ActorContext, key: string, id: string, body: unknown) {
    const profileId = uuid.parse(id),
      input = creditDeactivateSchema.parse(body);
    return this.command(
      actor,
      key,
      'finance.customer_credit.deactivate',
      { profileId, input },
      async (trx) => {
        const current = await this.row(trx, actor, profileId, true);
        if (current.version_no !== input.expected_version)
          throw new AppError(409, 'VERSION_CONFLICT', 'Profil kredit berubah; muat ulang.');
        if (current.credit_status === 'INACTIVE')
          throw new AppError(409, 'STATE_CONFLICT', 'Kredit pelanggan ini sudah dihentikan.');
        await sql`UPDATE customer_credit_profiles SET credit_status='INACTIVE',version_no=version_no+1,
            updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${profileId}::uuid`.execute(trx);
        return {
          result: await this.row(trx, actor, profileId),
          action: 'finance.customer_credit.deactivated',
          before: json({
            credit_status: 'ACTIVE',
            version_no: current.version_no,
            reason: input.reason,
          }),
        };
      },
      200,
    );
  }
}
