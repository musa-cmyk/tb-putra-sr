import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { OVERDUE_GRACE_DAYS } from '../customer-credit/customer-credit.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import {
  authorizeSalesCreditOverride,
  authorizeSalesCreditRead,
} from './sales-confirm-authority.js';

// CRD-01b (Owner decisions 2026-11-22 CR-01..CR-03; BR-03.08..03.11, BR-05.05, BR-05.06,
// Workflow 03-B §7/§8). Credit at the cashier: a sale may become a receivable only for a customer
// with an ACTIVE profile (term and limit set by the Owner). At POST the limit and the overdue
// policy (BLOCK after OVERDUE_GRACE_DAYS) are re-checked under the profile lock, so two parallel
// sales cannot use the same limit. A failing sale needs a one-sale override that the cashier
// requests and an independent Pemeriksa approves through F0-B; it expires at the end of the day.
// Migration 000081 re-checks everything at commit.

type Trx = Transaction<DatabaseSchema>;
export const SALES_CREDIT_SUBJECT = 'sales.credit_override';
export const SALES_CREDIT_ACTION = 'sales.order.credit_override';
export const SALES_CREDIT_REASON_MODULE = 'sales.credit_override';
export type CreditReason = 'OVER_LIMIT' | 'OVERDUE';

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesCreditOverrideInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    reason_code_id: uuid,
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export type CreditProfileFacts = {
  id: string;
  version_no: number;
  credit_limit: string;
  payment_term_days: number;
  credit_status: 'ACTIVE' | 'INACTIVE';
};
export type CreditExposure = {
  outstanding: string;
  overdue_invoices: number;
  overdue_amount: string;
};
export type SalesCreditOverrideRow = {
  id: string;
  company_id: string;
  sales_order_id: string;
  branch_id: string;
  counter_id: string;
  customer_id: string;
  credit_profile_id: string;
  status: 'REQUESTED' | 'APPROVED' | 'USED' | 'LAPSED';
  version_no: number;
  order_version: number;
  amount_limit: string;
  exposure_at_request: string;
  credit_limit_at_request: string;
  overdue_invoices_at_request: number;
  reasons: CreditReason[];
  reason_code_id: string;
  note: string | null;
  requested_by: string;
  requested_at: string;
  approval_request_id: string | null;
  approved_at: string | null;
  approved_by: string | null;
  expires_at: string | null;
  snapshot_json: JsonValue;
  snapshot_hash: string;
};
/** What a credit sale was posted under; recorded as the 000081 witness in the posting transaction. */
export type CreditGate = {
  profile: CreditProfileFacts;
  exposure: CreditExposure;
  reasons: CreditReason[];
  override: SalesCreditOverrideRow | null;
};
type OrderFacts = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  branch_id: string;
  counter_id: string | null;
  customer_id: string | null;
  fulfillment_type: string;
  settlement_intent: string | null;
  grand_total: string;
};

const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
const unavailable = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const rupiah = (value: string) =>
  'Rp ' + new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(Number(value));
const columns = sql.raw(`o.id,o.company_id,o.sales_order_id,o.branch_id,o.counter_id,o.customer_id,
  o.credit_profile_id,o.status,o.version_no,o.order_version,o.amount_limit::text,
  o.exposure_at_request::text,o.credit_limit_at_request::text,o.overdue_invoices_at_request,o.reasons,
  o.reason_code_id,o.note,o.requested_by,o.requested_at,o.approval_request_id,o.approved_at,
  o.approved_by,o.expires_at,o.snapshot_json,o.snapshot_hash`);

const NOT_ALLOWED =
  'Pelanggan ini belum boleh kredit/tempo. Minta Pemilik mengatur batas kredit dan lama tempo di halaman pelanggan.';
const reasonText: Record<CreditReason, string> = {
  OVER_LIMIT: 'Utang pelanggan akan melewati batas kredit',
  OVERDUE: `Pelanggan punya faktur yang telat bayar lebih dari ${OVERDUE_GRACE_DAYS} hari`,
};

@Injectable()
export class SalesCreditService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
  ) {}

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '23505' && e.constraint === 'sales_credit_overrides_live_uq')
          throw conflict('Penjualan ini sudah punya pengajuan pengecualian kredit.');
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Penjualan sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  async profile(trx: Trx, companyId: string, customerId: string, lock: 'UPDATE' | 'SHARE') {
    return (
      (
        await sql<CreditProfileFacts>`SELECT id,version_no,credit_limit::text,payment_term_days,credit_status
          FROM customer_credit_profiles WHERE company_id=${companyId} AND customer_id=${customerId}::uuid
          ${lock === 'UPDATE' ? sql`FOR UPDATE` : sql`FOR SHARE`}`.execute(trx)
      ).rows[0] ?? null
    );
  }
  static eligible(profile: CreditProfileFacts | null): profile is CreditProfileFacts {
    return (
      profile !== null &&
      profile.credit_status === 'ACTIVE' &&
      profile.payment_term_days > 0 &&
      scaled(profile.credit_limit, 2) > 0n
    );
  }

  /** BR-03.08 exposure from the canonical ledger function shared with the commit check. */
  async exposure(trx: Trx, companyId: string, customerId: string): Promise<CreditExposure> {
    return (
      await sql<CreditExposure>`SELECT outstanding::numeric(19,2)::text outstanding,overdue_invoices,
          overdue_amount::numeric(19,2)::text overdue_amount
        FROM customer_credit_exposure(${companyId}::uuid,${customerId}::uuid,NULL,${OVERDUE_GRACE_DAYS}::int)`.execute(
        trx,
      )
    ).rows[0]!;
  }
  static reasons(profile: CreditProfileFacts, exposure: CreditExposure, total: string) {
    const out: CreditReason[] = [];
    if (scaled(exposure.outstanding, 2) + scaled(total, 2) > scaled(profile.credit_limit, 2))
      out.push('OVER_LIMIT');
    if (exposure.overdue_invoices > 0) out.push('OVERDUE');
    return out;
  }

  /** Confirm (SAL-05): the customer must be allowed credit; the binding goes into the witness. */
  async confirmBinding(trx: Trx, companyId: string, customerId: string) {
    const profile = await this.profile(trx, companyId, customerId, 'SHARE');
    if (!SalesCreditService.eligible(profile))
      throw new AppError(422, 'BUSINESS_RULE_VIOLATION', NOT_ALLOWED, false, [], 'BR-05.05');
    return {
      profile_id: profile.id,
      version_no: profile.version_no,
      credit_limit: profile.credit_limit,
      payment_term_days: profile.payment_term_days,
    };
  }

  private async liveOverride(trx: Trx, companyId: string, orderId: string, lock = false) {
    return (
      (
        await sql<
          SalesCreditOverrideRow & { approval_status: string | null; expired: boolean }
        >`SELECT ${columns},r.status approval_status,
            (o.expires_at IS NOT NULL AND o.expires_at<=clock_timestamp()) expired
          FROM sales_credit_overrides o
          LEFT JOIN approval_requests r ON r.company_id=o.company_id AND r.id=o.approval_request_id
          WHERE o.company_id=${companyId} AND o.sales_order_id=${orderId}::uuid
            AND o.status IN ('REQUESTED','APPROVED','USED') ${lock ? sql`FOR UPDATE OF o` : sql``}`.execute(
          trx,
        )
      ).rows[0] ?? null
    );
  }
  private static usable(
    o: (SalesCreditOverrideRow & { expired: boolean }) | null,
    order: OrderFacts,
    profile: CreditProfileFacts,
    exposure: CreditExposure,
  ) {
    return (
      o !== null &&
      o.status === 'APPROVED' &&
      !o.expired &&
      o.order_version === order.version_no &&
      o.customer_id === order.customer_id &&
      o.credit_profile_id === profile.id &&
      scaled(o.amount_limit, 2) === scaled(order.grand_total, 2) &&
      scaled(exposure.outstanding, 2) <= scaled(o.exposure_at_request, 2) &&
      exposure.overdue_invoices <= o.overdue_invoices_at_request
    );
  }

  /**
   * POST (SAL-07) for a CREDIT pickup: hold the profile, recompute exposure and overdue, and
   * either pass or use the approved override of this exact sale version. Refuses otherwise.
   */
  async postGate(trx: Trx, companyId: string, order: OrderFacts): Promise<CreditGate> {
    if (!order.customer_id)
      throw AppError.validation(
        'customer_id',
        'IDENTIFIED_CUSTOMER_REQUIRED',
        'Penjualan kredit memerlukan pelanggan terdaftar.',
      );
    const profile = await this.profile(trx, companyId, order.customer_id, 'UPDATE');
    if (!SalesCreditService.eligible(profile))
      throw new AppError(422, 'BUSINESS_RULE_VIOLATION', NOT_ALLOWED, false, [], 'BR-05.05');
    const exposure = await this.exposure(trx, companyId, order.customer_id);
    const reasons = SalesCreditService.reasons(profile, exposure, order.grand_total);
    if (!reasons.length) return { profile, exposure, reasons, override: null };
    const override = await this.liveOverride(trx, companyId, order.id, true);
    if (!SalesCreditService.usable(override, order, profile, exposure))
      throw new AppError(
        409,
        'CREDIT_LIMIT_EXCEEDED',
        reasons.map((r) => reasonText[r]).join('; ') +
          '. Minta persetujuan Pemeriksa untuk pengecualian, atau batalkan pesanan lalu buat ulang sebagai tunai.',
        false,
        [],
        reasons.includes('OVER_LIMIT') ? 'BR-03.09' : 'BR-03.10',
      );
    return { profile, exposure, reasons, override };
  }

  /** The 000081 witness of a credit posting; written before the order becomes POSTED. */
  async recordPosting(
    trx: Trx,
    actor: ActorContext,
    input: {
      gate: CreditGate;
      orderId: string;
      invoiceId: string;
      customerId: string;
      grandTotal: string;
      invoiceDate: string;
      dueDate: string;
      postedAt: string;
    },
  ) {
    const { gate } = input;
    if (gate.override) {
      const used =
        await sql`UPDATE sales_credit_overrides SET status='USED',version_no=version_no+1,
          used_txid=txid_current(),used_at=${input.postedAt}::timestamptz
        WHERE company_id=${actor.companyId} AND id=${gate.override.id}::uuid AND status='APPROVED'`.execute(
          trx,
        );
      if (used.numAffectedRows !== 1n)
        throw conflict('Pengecualian kredit sudah tidak berlaku; muat ulang.', true);
    }
    await sql`INSERT INTO sales_credit_postings(id,company_id,sales_order_id,sales_invoice_id,customer_id,
        credit_profile_id,profile_version,credit_limit,payment_term_days,exposure_before,grand_total,
        overdue_invoices,override_id,invoice_date,due_date,actor_id,posted_at)
      VALUES(${randomUUID()},${actor.companyId},${input.orderId}::uuid,${input.invoiceId}::uuid,
        ${input.customerId}::uuid,${gate.profile.id}::uuid,${gate.profile.version_no},
        ${gate.profile.credit_limit}::numeric,${gate.profile.payment_term_days},
        ${gate.exposure.outstanding}::numeric,${input.grandTotal}::numeric,${gate.exposure.overdue_invoices},
        ${gate.override?.id ?? null}::uuid,${input.invoiceDate}::date,${input.dueDate}::date,
        ${actor.userId},${input.postedAt}::timestamptz)`.execute(trx);
  }

  private async order(trx: Trx, companyId: string, orderId: string): Promise<OrderFacts> {
    const order = (
      await sql<OrderFacts>`SELECT id,document_no,status,version_no,branch_id,counter_id,customer_id,
          fulfillment_type,settlement_intent,grand_total::text FROM sales_orders
        WHERE company_id=${companyId} AND id=${orderId}::uuid`.execute(trx)
    ).rows[0];
    if (!order) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Penjualan tidak ditemukan.');
    return order;
  }

  /** GET credit-check: what the cashier sees before posting a credit sale. */
  async check(actor: ActorContext, rawId: string, rawContext: SalesPosContext) {
    const id = uuid.parse(rawId),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      await authorizeSalesCreditRead(trx, actor, this.access, this.runtime, context, id);
      const order = await this.order(trx, actor.companyId, id);
      const profile = order.customer_id
        ? await this.profile(trx, actor.companyId, order.customer_id, 'SHARE')
        : null;
      const allowed = SalesCreditService.eligible(profile);
      const exposure =
        order.customer_id && allowed
          ? await this.exposure(trx, actor.companyId, order.customer_id)
          : null;
      const reasons =
        allowed && exposure ? SalesCreditService.reasons(profile, exposure, order.grand_total) : [];
      const current = await this.liveOverride(trx, actor.companyId, id);
      const covered =
        allowed && exposure && reasons.length
          ? SalesCreditService.usable(current, order, profile, exposure)
          : false;
      const reasonCodes = (
        await sql<{
          id: string;
          name: string;
          requires_note: boolean;
        }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${actor.companyId}
          AND module=${SALES_CREDIT_REASON_MODULE} AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
          trx,
        )
      ).rows;
      const due = allowed
        ? (
            await sql<{
              day: string;
            }>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date
              + ${profile.payment_term_days}::int,'YYYY-MM-DD') AS "day"`.execute(trx)
          ).rows[0]!.day
        : null;
      return json({
        order: {
          id: order.id,
          document_no: order.document_no,
          status: order.status,
          version_no: order.version_no,
          grand_total: order.grand_total,
          settlement_intent: order.settlement_intent,
        },
        credit_allowed: allowed,
        profile: allowed
          ? {
              credit_limit: profile.credit_limit,
              payment_term_days: profile.payment_term_days,
            }
          : null,
        exposure: exposure && {
          ...exposure,
          grace_days: OVERDUE_GRACE_DAYS,
          after_sale: formatted(scaled(exposure.outstanding, 2) + scaled(order.grand_total, 2), 2),
        },
        due_date_if_posted_today: due,
        reasons,
        needs_override: reasons.length > 0 && !covered,
        override_ready: covered,
        reason_codes: reasonCodes,
        current: current && {
          id: current.id,
          status: current.status,
          approval_request_id: current.approval_request_id,
          approval_status: current.approval_status,
          expires_at: current.expires_at,
          expired: current.expired,
          order_version: current.order_version,
        },
      });
    });
  }

  private payload(
    order: OrderFacts,
    profile: CreditProfileFacts,
    exposure: CreditExposure,
    reasons: CreditReason[],
    request: { reason_code_id: string; note: string | null; requested_by: string },
  ): JsonValue {
    return json({
      order: {
        id: order.id,
        document_no: order.document_no,
        version_no: order.version_no,
        branch_id: order.branch_id,
        counter_id: order.counter_id,
        customer_id: order.customer_id,
        grand_total: order.grand_total,
      },
      profile: {
        id: profile.id,
        version_no: profile.version_no,
        credit_limit: profile.credit_limit,
        payment_term_days: profile.payment_term_days,
      },
      exposure,
      reasons,
      reason_code_id: request.reason_code_id,
      note: request.note,
      requested_by: request.requested_by,
    });
  }

  private async eligibility(trx: Trx, companyId: string, order: OrderFacts) {
    if (!['CONFIRMED', 'APPROVED'].includes(order.status))
      throw conflict('Pengecualian kredit hanya untuk penjualan yang sudah dikonfirmasi.');
    if (order.settlement_intent !== 'CREDIT')
      throw conflict('Penjualan ini tidak memakai kredit/tempo.');
    if (order.fulfillment_type !== 'PICKUP')
      throw unavailable('Penjualan kredit dengan pengantaran belum tersedia.');
    if (!order.customer_id)
      throw AppError.validation(
        'customer_id',
        'IDENTIFIED_CUSTOMER_REQUIRED',
        'Penjualan kredit memerlukan pelanggan terdaftar.',
      );
    const profile = await this.profile(trx, companyId, order.customer_id, 'SHARE');
    if (!SalesCreditService.eligible(profile))
      throw new AppError(422, 'BUSINESS_RULE_VIOLATION', NOT_ALLOWED, false, [], 'BR-05.05');
    const exposure = await this.exposure(trx, companyId, order.customer_id);
    return {
      profile,
      exposure,
      reasons: SalesCreditService.reasons(profile, exposure, order.grand_total),
    };
  }

  /** Request one override for this exact sale version and its F0-B approval atomically. */
  async request(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesCreditOverrideInput.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      await authorizeSalesCreditOverride(trx, actor, this.access, this.runtime, context, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: SALES_CREDIT_ACTION,
        key,
        requestHash: this.idempotency.requestHash({
          id,
          input,
          context,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay) {
        if (claim.resourceId !== id)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada penjualan lain.');
        return claim.responseJson;
      }
      const order = await this.order(trx, actor.companyId, id);
      if (order.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi penjualan berubah; muat ulang.');
      const { profile, exposure, reasons } = await this.eligibility(trx, actor.companyId, order);
      if (!reasons.length)
        throw conflict('Penjualan ini masih dalam batas kredit; tidak perlu persetujuan.');
      const reason = (
        await sql<{ requires_note: boolean; requires_attachment: boolean }>`SELECT requires_note,
          requires_attachment FROM reason_codes WHERE company_id=${actor.companyId}
          AND id=${input.reason_code_id}::uuid AND module=${SALES_CREDIT_REASON_MODULE} AND active
          AND deleted_at IS NULL FOR SHARE`.execute(trx)
      ).rows[0];
      if (!reason)
        throw AppError.validation(
          'reason_code_id',
          'REASON_REQUIRED',
          'Pilih alasan pengecualian kredit yang aktif.',
        );
      if (reason.requires_note && !input.note)
        throw AppError.validation(
          'note',
          'REASON_NOTE_REQUIRED',
          'Alasan ini wajib diberi catatan.',
        );
      if (reason.requires_attachment)
        throw unavailable('Alasan yang wajib lampiran belum didukung untuk pengecualian kredit.');

      // An ended, expired or outdated override lapses so the sale can be requested again.
      const current = await this.liveOverride(trx, actor.companyId, id, true);
      if (current) {
        if (current.status === 'USED') throw conflict('Pengecualian kredit sudah dipakai.');
        const ended =
          current.status === 'REQUESTED' &&
          ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(current.approval_status ?? '');
        const outdated =
          current.status === 'APPROVED' &&
          (current.expired || current.order_version !== order.version_no);
        if (!ended && !outdated)
          throw conflict(
            current.status === 'APPROVED'
              ? 'Pengecualian kredit sudah disetujui; lanjutkan posting penjualan.'
              : 'Penjualan ini sudah punya pengajuan pengecualian kredit yang menunggu pemeriksa.',
          );
        await sql`UPDATE sales_credit_overrides SET status='LAPSED',version_no=version_no+1,
            lapsed_at=clock_timestamp()
          WHERE company_id=${actor.companyId} AND id=${current.id}`.execute(trx);
      }

      const overrideId = randomUUID();
      const request = {
        reason_code_id: input.reason_code_id,
        note: input.note ?? null,
        requested_by: actor.userId,
      };
      const payload = this.payload(order, profile, exposure, reasons, request);
      const hash = this.idempotency.requestHash(payload);
      await sql`INSERT INTO sales_credit_overrides(id,company_id,sales_order_id,branch_id,counter_id,customer_id,
          credit_profile_id,status,order_version,amount_limit,exposure_at_request,credit_limit_at_request,
          overdue_invoices_at_request,reasons,reason_code_id,note,requested_by,requested_session_id,
          snapshot_json,snapshot_hash)
        VALUES(${overrideId},${actor.companyId},${id}::uuid,${order.branch_id}::uuid,${context.counter_id}::uuid,
          ${order.customer_id}::uuid,${profile.id}::uuid,'REQUESTED',${order.version_no},
          ${order.grand_total}::numeric,${exposure.outstanding}::numeric,${profile.credit_limit}::numeric,
          ${exposure.overdue_invoices},${reasons}::text[],${input.reason_code_id}::uuid,${request.note},
          ${actor.userId},${actor.sessionId},${JSON.stringify(payload)}::jsonb,${hash})`.execute(
        trx,
      );
      const approval = await this.requests.createWithinTransaction(
        trx,
        actor,
        `sales-credit:${overrideId}`,
        {
          subjectType: SALES_CREDIT_SUBJECT,
          subjectId: overrideId,
          actionCode: SALES_CREDIT_ACTION,
          proposedPayload: payload,
          payloadSchemaVersion: 1,
          expectedSubjectVersion: 1,
        },
      );
      await sql`UPDATE sales_credit_overrides SET approval_request_id=${approval.id}::uuid
        WHERE company_id=${actor.companyId} AND id=${overrideId}`.execute(trx);

      const result = {
        id: overrideId,
        sales_order_id: id,
        order_document_no: order.document_no,
        status: 'REQUESTED' as const,
        amount_limit: order.grand_total,
        reasons,
        approval: { id: approval.id, document_no: approval.document_no, status: approval.status },
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.credit_override.requested',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: order.branch_id,
        after: json({ ...result, snapshot_hash: hash }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'credit_override.requested',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 202,
        responseJson: json(result),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return json(result);
    });
  }

  async row(
    trx: Trx,
    companyId: string,
    overrideId: string,
    lock = false,
  ): Promise<SalesCreditOverrideRow> {
    const row = (
      await sql<SalesCreditOverrideRow>`SELECT ${columns} FROM sales_credit_overrides o
        WHERE o.company_id=${companyId} AND o.id=${overrideId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row)
      throw new AppError(
        404,
        'RESOURCE_NOT_FOUND',
        'Pengajuan pengecualian kredit tidak ditemukan.',
      );
    return row;
  }

  /** Payload recomputed from the database now; equal to the stored one while nothing changed. */
  async canonical(trx: Trx, row: SalesCreditOverrideRow): Promise<JsonValue> {
    const order = await this.order(trx, row.company_id, row.sales_order_id);
    const profile = order.customer_id
      ? await this.profile(trx, row.company_id, order.customer_id, 'SHARE')
      : null;
    if (!profile || !order.customer_id) return json({ stale: true });
    const exposure = await this.exposure(trx, row.company_id, order.customer_id);
    return this.payload(
      order,
      profile,
      exposure,
      SalesCreditService.reasons(profile, exposure, order.grand_total),
      row,
    );
  }

  async lock(trx: Trx, companyId: string, overrideId: string) {
    const row = await this.row(trx, companyId, overrideId, true);
    await sql`SELECT id FROM sales_orders WHERE company_id=${companyId} AND id=${row.sales_order_id}
      FOR UPDATE`.execute(trx);
    await sql`SELECT id FROM customer_credit_profiles WHERE company_id=${companyId}
      AND id=${row.credit_profile_id} FOR UPDATE`.execute(trx);
  }

  /** Activation by the approving checker: the override becomes usable until the end of the day. */
  async activate(trx: Trx, actor: ActorContext, overrideId: string) {
    const row = await this.row(trx, actor.companyId, overrideId, true);
    if (row.status !== 'REQUESTED')
      throw conflict('Pengajuan pengecualian kredit ini sudah selesai.');
    if (this.idempotency.requestHash(await this.canonical(trx, row)) !== row.snapshot_hash)
      throw conflict(
        'Penjualan atau utang pelanggan berubah sejak diajukan; minta kasir mengajukan ulang.',
      );
    const order = await this.order(trx, actor.companyId, row.sales_order_id);
    await this.eligibility(trx, actor.companyId, order);
    const at = (
      await sql<{ at: Date; until: Date }>`SELECT clock_timestamp() AS "at",
          ((date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Jakarta') + interval '1 day')
            AT TIME ZONE 'Asia/Jakarta') AS "until"`.execute(trx)
    ).rows[0]!;
    await sql`UPDATE sales_credit_overrides SET status='APPROVED',version_no=version_no+1,
        approved_at=${at.at.toISOString()}::timestamptz,approved_by=${actor.userId},
        expires_at=${at.until.toISOString()}::timestamptz
      WHERE company_id=${actor.companyId} AND id=${overrideId}::uuid`.execute(trx);
    return {
      id: overrideId,
      version_no: row.version_no + 1,
      status: 'APPROVED' as const,
      sales_order_id: row.sales_order_id,
      order_document_no: order.document_no,
      amount_limit: row.amount_limit,
      reasons: row.reasons,
      approved_at: at.at.toISOString(),
      expires_at: at.until.toISOString(),
    };
  }

  /** Plain-language summary for the Pemeriksa (no raw ids), read from the database. */
  async describe(trx: Trx, row: SalesCreditOverrideRow): Promise<JsonValue> {
    const head = (
      await sql<{
        order_no: string;
        customer: string;
        requester: string;
        reason: string;
        term: number;
      }>`SELECT s.document_no order_no,c.name customer,COALESCE(e.full_name,u.username) requester,
          r.name reason,p.payment_term_days term
        FROM sales_credit_overrides o
        JOIN sales_orders s ON s.company_id=o.company_id AND s.id=o.sales_order_id
        JOIN customers c ON c.company_id=o.company_id AND c.id=o.customer_id
        JOIN customer_credit_profiles p ON p.company_id=o.company_id AND p.id=o.credit_profile_id
        JOIN users u ON u.company_id=o.company_id AND u.id=o.requested_by
        LEFT JOIN employees e ON e.company_id=u.company_id AND e.id=u.employee_id
        JOIN reason_codes r ON r.company_id=o.company_id AND r.id=o.reason_code_id
        WHERE o.company_id=${row.company_id} AND o.id=${row.id}::uuid`.execute(trx)
    ).rows[0]!;
    const after = formatted(scaled(row.exposure_at_request, 2) + scaled(row.amount_limit, 2), 2);
    return json({
      penjualan: head.order_no,
      pelanggan: head.customer,
      diajukan_oleh: head.requester,
      alasan: head.reason,
      catatan: row.note ?? '—',
      total_penjualan: rupiah(row.amount_limit),
      batas_kredit: rupiah(row.credit_limit_at_request),
      utang_saat_diajukan: rupiah(row.exposure_at_request),
      utang_jika_disetujui: rupiah(after),
      faktur_telat_lebih_dari_7_hari: row.overdue_invoices_at_request,
      masalah: row.reasons.map((r) => reasonText[r]),
      status_pengajuan:
        row.status === 'APPROVED'
          ? 'Disetujui, menunggu kasir memposting'
          : row.status === 'USED'
            ? 'Sudah dipakai'
            : row.status === 'LAPSED'
              ? 'Gugur'
              : 'Menunggu keputusan',
      jika_disetujui: [
        `Kasir boleh memposting penjualan ini sebagai kredit dengan tempo ${head.term} hari`,
        'Hanya berlaku untuk penjualan ini dan nilai ini, sampai akhir hari ini',
        'Batas kredit pelanggan tidak berubah',
      ],
    });
  }
}
