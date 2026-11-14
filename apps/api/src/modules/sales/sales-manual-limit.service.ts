import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { PricingService } from '../pricing/pricing.service.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import { freezeManualSnapshot, manualProposalHash } from '../pricing/manual-price.contract.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { readSalesDraftGrant, type SalesDraftGrant } from './sales-draft-authority.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { compareNominalLineAmount } from './sales-discount-calculation.js';
import { salesManualPermissions } from './sales-manual-permissions.js';

export const SALES_LIMIT_SUBJECT = 'sales.manual_limit';
export const SALES_LIMIT_ACTIVATE = 'pricing.manual_limit.activate';
export const SALES_LIMIT_DEACTIVATE = 'pricing.manual_limit.deactivate';
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const date = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
export const salesLimitInput = z
  .object({
    scope_type: z.enum(['COMPANY', 'BRANCH', 'ROLE', 'USER']),
    scope_id: uuid,
    allowance_amount: priceMoney,
    effective_from: date,
    effective_to: date.nullable(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict()
  .refine(
    (value) => value.effective_to === null || value.effective_to > value.effective_from,
    'Periode konfigurasi tidak sah.',
  );
export type SalesLimitInput = z.infer<typeof salesLimitInput>;
export type SalesLimitRow = SalesLimitInput & {
  id: string;
  company_id: string;
  currency_code: string;
  active: boolean;
  version_no: number;
  approval_request_id: string | null;
  deactivation_request_id: string | null;
  created_by: string;
};
type Trx = Transaction<DatabaseSchema>;
export const salesLimitProposal = z
  .object({
    id: uuid,
    scope_type: z.enum(['COMPANY', 'BRANCH', 'ROLE', 'USER']),
    scope_id: uuid,
    allowance_amount: priceMoney,
    effective_from: date,
    effective_to: date.nullable(),
    configuration_reason: z.string().trim().min(1).max(1000),
    target_active: z.boolean(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

export class SalesManualLimitService {
  constructor(
    readonly db: Database,
    readonly pricing: PricingService,
    readonly runtime = new SalesDraftRuntime(),
  ) {}

  async lockCompany(trx: Trx, companyId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-manual-limits:${companyId}`},0))`.execute(
      trx,
    );
  }

  async row(trx: Trx, actor: ActorContext, id: string, lock = false): Promise<SalesLimitRow> {
    await this.runtime.assert(trx);
    const result = (
      await sql<
        Omit<SalesLimitRow, 'effective_from' | 'effective_to'> & {
          effective_from: Date;
          effective_to: Date | null;
        }
      >`SELECT id,company_id,scope_type,scope_id,allowance_amount,currency_code,effective_from,effective_to,reason,
       active,version_no,approval_request_id,deactivation_request_id,created_by FROM sales_manual_limits
       WHERE company_id=${actor.companyId} AND id=${uuid.parse(id)}::uuid ${lock ? sql`FOR UPDATE` : sql`FOR SHARE`}`.execute(
        trx,
      )
    ).rows[0];
    if (!result) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Konfigurasi limit tidak tersedia.');
    return {
      ...result,
      effective_from: result.effective_from.toISOString(),
      effective_to: result.effective_to?.toISOString() ?? null,
    };
  }
  async authorizeManager(
    trx: Trx,
    actor: ActorContext,
    input: Pick<SalesLimitInput, 'scope_type' | 'scope_id'>,
  ) {
    await this.runtime.assert(trx);
    const scopes = await this.pricing.authorize(trx, actor, salesManualPermissions.LIMIT_MANAGE);
    if (
      !this.pricing.access.isContextAllowed(
        scopes,
        actor.companyId,
        input.scope_type === 'BRANCH' ? input.scope_id : undefined,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Scope konfigurasi limit berada di luar izin.');
    if (input.scope_type === 'COMPANY') {
      if (input.scope_id !== actor.companyId)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Scope konfigurasi tidak tersedia.');
    } else {
      const table = { BRANCH: 'branches', ROLE: 'roles', USER: 'users' }[input.scope_type];
      const target =
        await sql`SELECT id FROM ${sql.table(table)} WHERE company_id=${actor.companyId} AND id=${input.scope_id}::uuid AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        );
      if (!target.rows.length)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Target konfigurasi tidak tersedia.');
    }
  }
  payload(row: SalesLimitRow, targetActive: boolean, reason: string) {
    return salesLimitProposal.parse({
      id: row.id,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      allowance_amount: row.allowance_amount,
      effective_from: row.effective_from,
      effective_to: row.effective_to,
      configuration_reason: row.reason,
      target_active: targetActive,
      reason,
    });
  }
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = salesLimitInput.parse(raw);
    return this.db.transaction().execute(async (trx) => {
      await this.authorizeManager(trx, actor, input);
      await this.lockCompany(trx, actor.companyId);
      const claim = await this.pricing.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.manual_limit.create',
        key,
        requestHash: this.pricing.idempotency.requestHash({ actor: actor.userId, input }),
      });
      if (claim.replay) return claim.responseJson as unknown as SalesLimitRow;
      const now = (
        await sql<{ at: Date }>`SELECT clock_timestamp() at`.execute(trx)
      ).rows[0]!.at.toISOString();
      if (input.effective_from < now)
        throw AppError.validation(
          'effective_from',
          'BACKDATE_FORBIDDEN',
          'Konfigurasi tidak boleh berlaku surut.',
        );
      const id = randomUUID();
      await sql`INSERT INTO sales_manual_limits(id,company_id,scope_type,scope_id,allowance_amount,effective_from,effective_to,reason,created_by)
        VALUES(${id},${actor.companyId},${input.scope_type},${input.scope_id},${input.allowance_amount},${input.effective_from}::timestamptz,${input.effective_to}::timestamptz,${input.reason},${actor.userId})`.execute(
        trx,
      );
      const row = await this.row(trx, actor, id);
      await this.pricing.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.manual_limit.created',
        entityType: SALES_LIMIT_SUBJECT,
        entityId: id,
        requestId: actor.requestId,
        after: {
          id,
          scope_type: input.scope_type,
          scope_id: input.scope_id,
          active: false,
          version_no: 1,
        },
      });
      await this.pricing.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: SALES_LIMIT_SUBJECT,
        aggregateId: id,
        eventType: 'sales.manual_limit.created',
        requestId: actor.requestId,
        payload: { active: false, version_no: 1 },
      });
      await this.pricing.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(row),
        resourceType: SALES_LIMIT_SUBJECT,
        resourceId: id,
      });
      return row;
    });
  }
  async propose(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
    targetActive: boolean,
    reason: string,
    requests: ApprovalRequestService,
  ) {
    return this.db.transaction().execute(async (trx) => {
      const row = await this.row(trx, actor, id);
      await this.authorizeManager(trx, actor, row);
      return requests.createWithinTransaction(trx, actor, key, {
        subjectType: SALES_LIMIT_SUBJECT,
        subjectId: row.id,
        actionCode: targetActive ? SALES_LIMIT_ACTIVATE : SALES_LIMIT_DEACTIVATE,
        payloadSchemaVersion: 1,
        expectedSubjectVersion: expected,
        proposedPayload: this.payload(row, targetActive, reason),
      });
    });
  }
  // Port baca konfigurasi canonical di transaksi Sales yang sama. Nilai ini
  // tidak memberi hak override; command wajib memeriksa permission/reason/floor.
  async resolveWithinTransaction(grant: SalesDraftGrant, trx: Trx) {
    await this.runtime.assert(trx);
    const state = readSalesDraftGrant(grant, trx);
    await this.lockCompany(trx, state.actor.companyId);
    if (!state.orderId)
      throw new AppError(409, 'STATE_CONFLICT', 'Konfigurasi manual harus terikat order nyata.');
    const roles = (await this.pricing.access.roles(state.actor, trx)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    const roleClause = roles.length
      ? sql`l.scope_type='ROLE' AND l.scope_id IN (${sql.join(roles)})`
      : sql`false`;
    const rows = (
      await sql<{
        id: string;
        scope_type: string;
        scope_id: string;
        allowance_amount: string;
        effective_from: Date;
        effective_to: Date | null;
        version_no: number;
        approval_request_id: string;
      }>`SELECT l.id,l.scope_type,l.scope_id,l.allowance_amount,l.effective_from,l.effective_to,l.version_no,l.approval_request_id
       FROM sales_manual_limits l JOIN approval_requests r ON r.company_id=l.company_id AND r.id=l.approval_request_id
       WHERE l.company_id=${state.actor.companyId} AND l.active AND l.effective_from<=clock_timestamp()
       AND (l.effective_to IS NULL OR l.effective_to>clock_timestamp()) AND r.status='APPROVED'
       AND r.subject_type=${SALES_LIMIT_SUBJECT} AND r.subject_id=l.id AND r.action_code=${SALES_LIMIT_ACTIVATE}
       AND (r.proposed_payload_json->>'allowance_amount')=l.allowance_amount::text
       AND ((l.scope_type='COMPANY' AND l.scope_id=${state.actor.companyId}::uuid)
         OR (l.scope_type='BRANCH' AND l.scope_id=${state.context.branch_id}::uuid)
         OR (l.scope_type='USER' AND l.scope_id=${state.actor.userId}::uuid) OR (${roleClause}))
       ORDER BY l.scope_type,l.scope_id,l.id FOR SHARE OF l,r`.execute(trx)
    ).rows;
    const configurations = rows.map((row) => ({
      ...row,
      effective_from: row.effective_from.toISOString(),
      effective_to: row.effective_to?.toISOString() ?? null,
    }));
    const snapshot = {
      company_id: state.actor.companyId,
      actor_id: state.actor.userId,
      order_id: state.orderId,
      branch_id: state.context.branch_id,
      basis: 'IDR_PER_LINE_COMBINED_SB06' as const,
      allowance_amount: compareNominalLineAmount(
        '0.000000',
        rows.map((row) => row.allowance_amount),
      ).effective_limit,
      configurations,
      usable_for_sale: false as const,
    };
    return freezeManualSnapshot({
      ...snapshot,
      configuration_fingerprint: manualProposalHash(snapshot),
    });
  }
}
