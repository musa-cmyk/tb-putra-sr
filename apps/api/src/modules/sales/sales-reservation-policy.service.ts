import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { PricingService } from '../pricing/pricing.service.js';
import type { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { manualProposalHash, freezeManualSnapshot } from '../pricing/manual-price.contract.js';
import { readSalesConfirmGrant, type SalesConfirmGrant } from './sales-confirm-authority.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';

export const SALES_RESERVATION_POLICY_SUBJECT = 'sales.reservation_policy';
export const SALES_RESERVATION_POLICY_ACTIVATE = 'sales.reservation_policy.activate';
export const SALES_RESERVATION_POLICY_DEACTIVATE = 'sales.reservation_policy.deactivate';
export const SALES_RESERVATION_CONFIGURE = 'sales.reservation.configure';
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const at = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
const fields = {
  scope_type: z.literal('COMPANY'),
  scope_id: uuid,
  timing: z.literal('ON_CONFIRM'),
  expiry_mode: z.enum(['MANUAL_RELEASE', 'FIXED_DURATION']),
  expiry_seconds: z.number().int().positive().max(2147483647).nullable(),
  effective_from: at,
  effective_to: at.nullable(),
};
function validPeriod(v: {
  effective_from: string;
  effective_to: string | null;
  expiry_mode: string;
  expiry_seconds: number | null;
}) {
  return (
    (v.effective_to === null || v.effective_to > v.effective_from) &&
    (v.expiry_mode === 'MANUAL_RELEASE' ? v.expiry_seconds === null : v.expiry_seconds !== null)
  );
}
export const salesReservationPolicyInput = z
  .object({ ...fields, reason: z.string().trim().min(1).max(1000) })
  .strict()
  .refine(validPeriod, 'Periode atau mode expiry belum lengkap.');
export const salesReservationPolicyProposal = z
  .object({
    id: uuid,
    ...fields,
    configuration_reason: z.string().trim().min(1).max(1000),
    target_active: z.boolean(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict()
  .refine(validPeriod, 'Periode atau mode expiry belum lengkap.');
export type SalesReservationPolicyRow = z.infer<typeof salesReservationPolicyInput> & {
  id: string;
  company_id: string;
  active: boolean;
  version_no: number;
  approval_request_id: string | null;
  deactivation_request_id: string | null;
  created_by: string;
};
type Trx = Transaction<DatabaseSchema>;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as JsonValue;
const unavailable = () =>
  new AppError(
    409,
    'DEPENDENCY_UNAVAILABLE',
    'Konfigurasi reservasi delivery ON_CONFIRM yang lengkap, efektif dan disahkan belum tersedia.',
  );

export class SalesReservationPolicyService {
  constructor(
    readonly db: Database,
    readonly pricing: PricingService,
    readonly runtime = new SalesDraftRuntime(),
  ) {}
  async lockCompany(trx: Trx, company: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-reservation-policy:${company}`},0))`.execute(
      trx,
    );
  }
  async row(
    trx: Trx,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<SalesReservationPolicyRow> {
    // Owner decision 2026-11-29 (DLV-00): reservation policy works in the verified DEMO database
    // or in an approved business (LIVE) activation; mode() refuses everything else.
    await this.runtime.mode(trx, actor.companyId);
    const r = (
      await sql<
        Omit<SalesReservationPolicyRow, 'effective_from' | 'effective_to'> & {
          effective_from: Date;
          effective_to: Date | null;
        }
      >`SELECT id,company_id,scope_type,scope_id,timing,expiry_mode,expiry_seconds,effective_from,effective_to,reason,active,version_no,approval_request_id,deactivation_request_id,created_by FROM sales_reservation_policies WHERE company_id=${actor.companyId} AND id=${uuid.parse(id)}::uuid ${lock ? sql`FOR UPDATE` : sql`FOR SHARE`}`.execute(
        trx,
      )
    ).rows[0];
    if (!r) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Konfigurasi reservasi tidak tersedia.');
    return {
      ...r,
      effective_from: r.effective_from.toISOString(),
      effective_to: r.effective_to?.toISOString() ?? null,
    };
  }
  async authorizeManager(
    trx: Trx,
    actor: ActorContext,
    input: Pick<SalesReservationPolicyRow, 'scope_type' | 'scope_id'>,
  ) {
    await this.runtime.mode(trx, actor.companyId);
    await this.pricing.authorize(trx, actor, SALES_RESERVATION_CONFIGURE);
    if (input.scope_type !== 'COMPANY' || input.scope_id !== actor.companyId)
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Konfigurasi reservasi harus milik company aktif.',
      );
  }
  payload(row: SalesReservationPolicyRow, target: boolean, reason: string) {
    return salesReservationPolicyProposal.parse({
      id: row.id,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      timing: row.timing,
      expiry_mode: row.expiry_mode,
      expiry_seconds: row.expiry_seconds,
      effective_from: row.effective_from,
      effective_to: row.effective_to,
      configuration_reason: row.reason,
      target_active: target,
      reason,
    });
  }
  async validateActivation(trx: Trx, row: SalesReservationPolicyRow) {
    await this.lockCompany(trx, row.company_id);
    const overlap = (
      await sql`SELECT id FROM sales_reservation_policies WHERE company_id=${row.company_id} AND active AND id<>${row.id} AND tstzrange(effective_from,effective_to,'[)') && tstzrange(${row.effective_from}::timestamptz,${row.effective_to}::timestamptz,'[)') FOR SHARE`.execute(
        trx,
      )
    ).rows;
    if (overlap.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Periode konfigurasi reservasi bertumpang tindih dengan konfigurasi aktif.',
      );
  }
  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = salesReservationPolicyInput.parse(raw);
    return this.db.transaction().execute(async (trx) => {
      await this.authorizeManager(trx, actor, input);
      await this.lockCompany(trx, actor.companyId);
      const claim = await this.pricing.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.reservation_policy.create',
        key,
        requestHash: this.pricing.idempotency.requestHash({ actor: actor.userId, input }),
      });
      if (claim.replay) return claim.responseJson as unknown as SalesReservationPolicyRow;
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
      await sql`INSERT INTO sales_reservation_policies(id,company_id,scope_type,scope_id,timing,expiry_mode,expiry_seconds,effective_from,effective_to,reason,created_by) VALUES(${id},${actor.companyId},${input.scope_type},${input.scope_id},${input.timing},${input.expiry_mode},${input.expiry_seconds},${input.effective_from}::timestamptz,${input.effective_to}::timestamptz,${input.reason},${actor.userId})`.execute(
        trx,
      );
      const row = await this.row(trx, actor, id);
      await this.pricing.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.reservation_policy.created',
        entityType: SALES_RESERVATION_POLICY_SUBJECT,
        entityId: id,
        requestId: actor.requestId,
        after: { id, active: false, version_no: 1 },
      });
      await this.pricing.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: SALES_RESERVATION_POLICY_SUBJECT,
        aggregateId: id,
        eventType: 'sales.reservation_policy.created',
        requestId: actor.requestId,
        payload: { active: false, version_no: 1 },
      });
      await this.pricing.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(row),
        resourceType: SALES_RESERVATION_POLICY_SUBJECT,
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
      await this.authorizeManager(trx, actor, row);
      return requests.createWithinTransaction(trx, actor, key, {
        subjectType: SALES_RESERVATION_POLICY_SUBJECT,
        subjectId: row.id,
        actionCode: target
          ? SALES_RESERVATION_POLICY_ACTIVATE
          : SALES_RESERVATION_POLICY_DEACTIVATE,
        payloadSchemaVersion: 1,
        expectedSubjectVersion: expected,
        proposedPayload: this.payload(row, target, reason),
      });
    });
  }
  async resolveWithinTransaction(grant: SalesConfirmGrant, trx: Trx) {
    const state = readSalesConfirmGrant(grant, trx);
    await this.runtime.mode(trx, state.actor.companyId);
    await this.lockCompany(trx, state.actor.companyId);
    const rows = (
      await sql<{
        id: string;
      }>`SELECT p.id FROM sales_reservation_policies p WHERE p.company_id=${state.actor.companyId} AND p.active AND p.effective_from<=${state.asOf}::timestamptz AND (p.effective_to IS NULL OR p.effective_to>${state.asOf}::timestamptz) ORDER BY p.id FOR SHARE`.execute(
        trx,
      )
    ).rows;
    if (rows.length !== 1) throw unavailable();
    const row = await this.row(trx, state.actor, rows[0]!.id);
    const request = (
      await sql<{
        id: string;
        proposed_payload_json: JsonValue;
      }>`SELECT id,proposed_payload_json FROM approval_requests WHERE company_id=${state.actor.companyId} AND id=${row.approval_request_id}::uuid AND status='APPROVED' AND subject_type=${SALES_RESERVATION_POLICY_SUBJECT} AND subject_id=${row.id}::uuid AND subject_version_no=${row.version_no - 1} AND action_code=${SALES_RESERVATION_POLICY_ACTIVATE} FOR SHARE`.execute(
        trx,
      )
    ).rows[0];
    if (!request) throw unavailable();
    const parsed = salesReservationPolicyProposal.safeParse(request.proposed_payload_json);
    if (
      !parsed.success ||
      !parsed.data.target_active ||
      manualProposalHash(parsed.data) !==
        manualProposalHash(this.payload(row, true, parsed.data.reason))
    )
      throw unavailable();
    const snapshot = {
      id: row.id,
      version_no: row.version_no,
      timing: row.timing,
      expiry_mode: row.expiry_mode,
      expiry_seconds: row.expiry_seconds,
      effective_from: row.effective_from,
      effective_to: row.effective_to,
      approval_request_id: request.id,
      proposal_hash: manualProposalHash(parsed.data),
    };
    return freezeManualSnapshot({
      ...snapshot,
      configuration_fingerprint: manualProposalHash(snapshot),
    });
  }
}
