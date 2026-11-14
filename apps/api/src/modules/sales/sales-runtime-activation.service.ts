import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';

// SIP-05 (00-governance/SALES_RUNTIME_ACTIVATION_OWNER_DECISION_2026-11-14.md): the business
// sales runtime is opened per company only through an independently approved F0-B request.
// Stage 1 records and approves the configuration; sales writers do not read it yet.
export const SALES_RUNTIME_SUBJECT = 'sales.runtime_activation';
export const SALES_RUNTIME_ACTIVATE = 'sales.runtime.activate';
export const SALES_RUNTIME_DEACTIVATE = 'sales.runtime.deactivate';
export const SALES_RUNTIME_CONFIGURE = 'sales.runtime.configure';
export const SALES_RUNTIME_PROFILE = 'NO_TAX_ROUND_100' as const;

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const at = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
const prefix = z.string().regex(/^[A-Z]{2,6}$/, 'Awalan 2–6 huruf kapital.');
const fields = {
  mode: z.literal('LIVE'),
  calculation_profile: z.literal(SALES_RUNTIME_PROFILE),
  order_prefix: prefix,
  invoice_prefix: prefix,
  effective_from: at,
};
const distinctPrefixes = (v: { order_prefix: string; invoice_prefix: string }) =>
  v.order_prefix !== v.invoice_prefix;
export const salesRuntimeActivationInput = z
  .object({ ...fields, reason: z.string().trim().min(1).max(1000) })
  .strict()
  .refine(distinctPrefixes, 'Awalan pesanan dan faktur harus berbeda.');
export const salesRuntimeActivationProposal = z
  .object({
    id: uuid,
    ...fields,
    configuration_reason: z.string().trim().min(1).max(1000),
    target_active: z.boolean(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict()
  .refine(distinctPrefixes, 'Awalan pesanan dan faktur harus berbeda.');
export type SalesRuntimeActivationRow = z.infer<typeof salesRuntimeActivationInput> & {
  id: string;
  company_id: string;
  active: boolean;
  version_no: number;
  approval_request_id: string | null;
  deactivation_request_id: string | null;
  created_by: string;
};
export type SalesRuntimeActivationListItem = SalesRuntimeActivationRow & {
  /** True only for the approved activation that is effective now (sales_runtime_permitted). */
  live: boolean;
  pending_request: { id: string; action_code: string } | null;
};
type Trx = Transaction<DatabaseSchema>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;

export interface SalesLiveActivation {
  id: string;
  calculation_profile: typeof SALES_RUNTIME_PROFILE;
  order_prefix: string;
  invoice_prefix: string;
  version_no: number;
  approval_request_id: string;
}
/** Mirrors SQL sales_runtime_permitted(): active, effective and canonically approved. */
export async function readSalesLiveActivation(
  trx: Trx,
  companyId: string,
): Promise<SalesLiveActivation | null> {
  const rows = (
    await sql<SalesLiveActivation>`SELECT a.id,a.calculation_profile,a.order_prefix,a.invoice_prefix,a.version_no,a.approval_request_id
      FROM sales_runtime_activations a
      JOIN approval_requests r ON r.company_id=a.company_id AND r.id=a.approval_request_id
        AND r.status='APPROVED' AND r.subject_type=${SALES_RUNTIME_SUBJECT}
        AND r.subject_id=a.id AND r.action_code=${SALES_RUNTIME_ACTIVATE}
      WHERE a.company_id=${companyId}::uuid AND a.active AND a.effective_from<=clock_timestamp()`.execute(
      trx,
    )
  ).rows;
  return rows.length === 1 ? rows[0]! : null;
}

export class SalesRuntimeActivationService {
  constructor(
    readonly db: Database,
    readonly pricing: PricingService,
  ) {}
  async lockCompany(trx: Trx, company: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-runtime-activation:${company}`},0))`.execute(
      trx,
    );
  }
  async row(
    trx: Trx,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<SalesRuntimeActivationRow> {
    const r = (
      await sql<
        Omit<SalesRuntimeActivationRow, 'effective_from'> & { effective_from: Date }
      >`SELECT id,company_id,mode,calculation_profile,order_prefix,invoice_prefix,effective_from,reason,
          active,version_no,approval_request_id,deactivation_request_id,created_by
        FROM sales_runtime_activations WHERE company_id=${actor.companyId} AND id=${uuid.parse(id)}::uuid
        ${lock ? sql`FOR UPDATE` : sql`FOR SHARE`}`.execute(trx)
    ).rows[0];
    if (!r) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Aktivasi penjualan tidak tersedia.');
    return { ...r, effective_from: r.effective_from.toISOString() };
  }
  async authorizeManager(trx: Trx, actor: ActorContext) {
    await this.pricing.authorize(trx, actor, SALES_RUNTIME_CONFIGURE);
  }
  payload(row: SalesRuntimeActivationRow, target: boolean, reason: string) {
    return salesRuntimeActivationProposal.parse({
      id: row.id,
      mode: row.mode,
      calculation_profile: row.calculation_profile,
      order_prefix: row.order_prefix,
      invoice_prefix: row.invoice_prefix,
      effective_from: row.effective_from,
      configuration_reason: row.reason,
      target_active: target,
      reason,
    });
  }
  /** Activation needs no other active activation for the company (one LIVE runtime). */
  async validateActivation(trx: Trx, row: SalesRuntimeActivationRow) {
    await this.lockCompany(trx, row.company_id);
    const other = (
      await sql`SELECT id FROM sales_runtime_activations WHERE company_id=${row.company_id}
        AND active AND id<>${row.id} FOR SHARE`.execute(trx)
    ).rows;
    if (other.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Penjualan usaha sudah aktif; nonaktifkan aktivasi lama lebih dulu.',
      );
  }
  /** Newest activations first, with live state and any open approval request (admin screen). */
  async list(actor: ActorContext): Promise<SalesRuntimeActivationListItem[]> {
    return this.db.transaction().execute(async (trx) => {
      await this.authorizeManager(trx, actor);
      const live = await readSalesLiveActivation(trx, actor.companyId);
      const rows = (
        await sql<
          Omit<SalesRuntimeActivationRow, 'effective_from'> & {
            effective_from: Date;
            pending_id: string | null;
            pending_action: string | null;
          }
        >`SELECT a.id,a.company_id,a.mode,a.calculation_profile,a.order_prefix,a.invoice_prefix,a.effective_from,
            a.reason,a.active,a.version_no,a.approval_request_id,a.deactivation_request_id,a.created_by,
            p.id AS pending_id,p.action_code AS pending_action
          FROM sales_runtime_activations a
          LEFT JOIN LATERAL (SELECT r.id,r.action_code FROM approval_requests r
            WHERE r.company_id=a.company_id AND r.subject_type=${SALES_RUNTIME_SUBJECT} AND r.subject_id=a.id
              AND r.status IN ('PENDING','IN_REVIEW') ORDER BY r.created_at DESC,r.id LIMIT 1) p ON true
          WHERE a.company_id=${actor.companyId}::uuid
          ORDER BY a.created_at DESC,a.id LIMIT 50`.execute(trx)
      ).rows;
      return rows.map(({ pending_id, pending_action, ...r }) => ({
        ...r,
        effective_from: r.effective_from.toISOString(),
        live: live?.id === r.id,
        pending_request:
          pending_id && pending_action ? { id: pending_id, action_code: pending_action } : null,
      }));
    });
  }
  /** The approved, effective activation for a company, or null. */
  current(trx: Trx, companyId: string) {
    return readSalesLiveActivation(trx, companyId);
  }
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = salesRuntimeActivationInput.parse(raw);
    return this.db.transaction().execute(async (trx) => {
      await this.authorizeManager(trx, actor);
      await this.lockCompany(trx, actor.companyId);
      const claim = await this.pricing.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.runtime_activation.create',
        key,
        requestHash: this.pricing.idempotency.requestHash({ actor: actor.userId, input }),
      });
      if (claim.replay) return claim.responseJson as unknown as SalesRuntimeActivationRow;
      const now = (
        await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
      ).rows[0]!.at.toISOString();
      if (input.effective_from < now)
        throw AppError.validation(
          'effective_from',
          'BACKDATE_FORBIDDEN',
          'Aktivasi tidak boleh berlaku surut.',
        );
      const id = randomUUID();
      await sql`INSERT INTO sales_runtime_activations(id,company_id,mode,calculation_profile,order_prefix,
          invoice_prefix,effective_from,reason,created_by)
        VALUES(${id},${actor.companyId},${input.mode},${input.calculation_profile},${input.order_prefix},
          ${input.invoice_prefix},${input.effective_from}::timestamptz,${input.reason},${actor.userId})`.execute(
        trx,
      );
      const row = await this.row(trx, actor, id);
      await this.pricing.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.runtime_activation.created',
        entityType: SALES_RUNTIME_SUBJECT,
        entityId: id,
        requestId: actor.requestId,
        after: json(row),
      });
      await this.pricing.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: SALES_RUNTIME_SUBJECT,
        aggregateId: id,
        eventType: 'sales.runtime_activation.created',
        requestId: actor.requestId,
        payload: { active: false, version_no: 1 },
      });
      await this.pricing.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(row),
        resourceType: SALES_RUNTIME_SUBJECT,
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
    target: boolean,
    reason: string,
    requests: ApprovalRequestService,
  ) {
    return this.db.transaction().execute(async (trx) => {
      const row = await this.row(trx, actor, id);
      await this.authorizeManager(trx, actor);
      return requests.createWithinTransaction(trx, actor, key, {
        subjectType: SALES_RUNTIME_SUBJECT,
        subjectId: row.id,
        actionCode: target ? SALES_RUNTIME_ACTIVATE : SALES_RUNTIME_DEACTIVATE,
        payloadSchemaVersion: 1,
        expectedSubjectVersion: expected,
        proposedPayload: this.payload(row, target, reason),
      });
    });
  }
}
