import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
  type ApprovalSubjectAdapter,
} from '../approvals/approval-subject-adapter.js';
import { CASH_CLOSING_ACTION, CASH_CLOSING_SUBJECT } from './cash-session-close.service.js';

const money = z.string().regex(/^-?(0|[1-9]\d{0,16})\.\d{2}$/);
export const cashClosingProposal = z
  .object({
    cash_session_id: z.string().uuid(),
    document_no: z.string().min(1).max(64),
    attempt_no: z.number().int().positive(),
    expected_amount: money,
    actual_amount: money,
    variance_amount: money.refine((v) => v !== '0.00' && v !== '-0.00'),
    reason_code_id: z.string().uuid(),
    note: z.string().min(1).max(1000).nullable(),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type Session = {
  id: string;
  company_id: string;
  branch_id: string;
  counter_id: string;
  cashier_id: string;
  status: string;
  version_no: number;
  actual_amount_cache: string | null;
  variance_amount_cache: string | null;
};

// CSH-CLOSE-02: nonzero cash variance needs an independent checker. APPROVE closes the
// session; RETURN sends it back to counting (recount); REJECT leaves it for a new count.
@Injectable()
export class CashSessionClosingAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = CASH_CLOSING_SUBJECT;
  readonly module = 'cash';
  readonly supportedActionCodes = [CASH_CLOSING_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    @Inject(ApprovalSubjectAdapterRegistry) readonly registry: ApprovalSubjectAdapterRegistry,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'cash.session.close';
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private async session(
    trx: ApprovalAdapterContext['transaction'],
    company: string,
    id: string,
    lock = false,
  ) {
    return (
      await sql<Session>`SELECT id,company_id,branch_id,counter_id,cashier_id,status,version_no,
        actual_amount_cache::text,variance_amount_cache::text FROM cash_sessions
        WHERE company_id=${company} AND id=${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    if (!z.string().uuid().safeParse(input.subjectId).success) return null;
    const row = await this.session(trx, input.actor.companyId, input.subjectId);
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo: row.version_no,
      scope: { scopeType: 'BRANCH' as const, scopeId: row.branch_id },
      data: row,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = context.subject.data as Session;
    if (row.cashier_id === context.actor.userId) return true;
    const roles = (await this.access.roles(context.actor, context.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    if (!roles.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
        WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${CASH_CLOSING_SUBJECT}
          AND r.subject_id=${context.subjectId}::uuid AND step->>'approver_role_id' IN (${sql.join(roles)}) LIMIT 1`.execute(
          context.transaction,
        )
      ).rows.length,
    );
  }
  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    return Promise.resolve(cashClosingProposal.parse(proposal));
  }
  validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1) throw new AppError(409, 'STATE_CONFLICT', 'Versi payload tidak didukung.');
    const proposal = cashClosingProposal.parse(input),
      row = context.subject.data as Session;
    if (
      proposal.cash_session_id !== row.id ||
      row.status !== 'PENDING_APPROVAL' ||
      row.actual_amount_cache !== proposal.actual_amount ||
      row.variance_amount_cache !== proposal.variance_amount
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Penutupan kas berbeda dari pengajuan.');
    return Promise.resolve();
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ) {
    if (
      condition === null ||
      Array.isArray(condition) ||
      typeof condition !== 'object' ||
      Object.keys(condition).length
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Kondisi policy selisih kas belum didukung.');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as Session;
    return Promise.resolve({
      id: row.id,
      status: row.status,
      version_no: row.version_no,
      actual_amount: row.actual_amount_cache,
      variance_amount: row.variance_amount_cache,
    });
  }
  renderSafeProposedChange(_context: ApprovalAdapterContext, proposal: JsonValue) {
    return Promise.resolve(proposal);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.session(context.transaction, context.actor.companyId, context.subjectId, true);
  }
  private async request(context: ApprovalAdapterContext) {
    const row = (
      await sql<{
        id: string;
        requested_by: string;
      }>`SELECT r.id,r.requested_by FROM approval_requests r JOIN cash_session_closings w
        ON w.company_id=r.company_id AND w.approval_request_id=r.id
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${CASH_CLOSING_SUBJECT}
        AND r.subject_id=${context.subjectId}::uuid AND r.status IN ('PENDING','IN_REVIEW')
        AND w.attempt_no=(SELECT max(attempt_no) FROM cash_session_closings x
          WHERE x.company_id=w.company_id AND x.cash_session_id=w.cash_session_id)`.execute(
        context.transaction,
      )
    ).rows[0];
    if (!row) throw new AppError(409, 'STATE_CONFLICT', 'Pengajuan selisih kas tidak tersedia.');
    return row;
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    input: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, input, version);
    const row = context.subject.data as Session;
    if (row.cashier_id === context.actor.userId && !context.ownerDirect)
      throw new AppError(403, 'FORBIDDEN', 'Kasir tidak dapat menyetujui selisih kasnya sendiri.');
    await this.request(context);
    await sql`UPDATE cash_sessions SET status='CLOSED',version_no=version_no+1,closed_at=clock_timestamp(),
        closed_by=${context.actor.userId},updated_at=clock_timestamp(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid`.execute(
      context.transaction,
    );
    return this.result(context, row, 'CLOSED', 'cash.session.closed');
  }
  async projectReturnedOutcome(
    context: ApprovalAdapterContext,
    input: { approvalRequestId: string; comment: string },
  ): Promise<ApprovalSubjectActivationResult> {
    const row = context.subject.data as Session;
    if (row.status !== 'PENDING_APPROVAL')
      throw new AppError(409, 'STATE_CONFLICT', 'Sesi kas tidak sedang menunggu persetujuan.');
    const request = await this.request(context);
    if (request.id !== input.approvalRequestId)
      throw new AppError(409, 'STATE_CONFLICT', 'Pengajuan selisih kas tidak tersedia.');
    await sql`UPDATE cash_sessions SET status='CLOSING',version_no=version_no+1,actual_amount_cache=NULL,
        variance_amount_cache=NULL,updated_at=clock_timestamp(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid`.execute(
      context.transaction,
    );
    return this.result(context, row, 'CLOSING', 'cash.session.recount_requested');
  }
  private async result(
    context: ApprovalAdapterContext,
    before: Session,
    status: string,
    event: string,
  ): Promise<ApprovalSubjectActivationResult> {
    const after = (await this.session(context.transaction, context.actor.companyId, before.id))!;
    if (after.status !== status)
      throw new AppError(409, 'STATE_CONFLICT', 'Status sesi kas tidak berubah.');
    return {
      subject: { ...context.subject, versionNo: after.version_no, data: after },
      safeResult: { id: after.id, status: after.status, version_no: after.version_no },
      audit: {
        action: event,
        before: { id: before.id, status: before.status, version_no: before.version_no },
        after: { id: after.id, status: after.status, version_no: after.version_no },
      },
      event: {
        aggregateType: 'cash_session',
        aggregateId: after.id,
        eventType: event,
        payload: {
          status: after.status,
          version_no: after.version_no,
          actual_amount: after.actual_amount_cache,
          variance_amount: after.variance_amount_cache,
        },
      },
    };
  }
}
