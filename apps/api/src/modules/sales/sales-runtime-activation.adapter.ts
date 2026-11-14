import type { OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import { manualProposalHash } from '../pricing/manual-price.contract.js';
import type {
  ApprovalSubjectAdapterRegistry,
  ApprovalSubjectAdapter,
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import {
  type SalesRuntimeActivationService,
  type SalesRuntimeActivationRow,
  SALES_RUNTIME_SUBJECT,
  SALES_RUNTIME_CONFIGURE,
  SALES_RUNTIME_ACTIVATE,
  SALES_RUNTIME_DEACTIVATE,
  salesRuntimeActivationProposal,
} from './sales-runtime-activation.service.js';

// SIP-05a: F0-B subject adapter; maker needs sales.runtime.configure, checker must be independent.
export class SalesRuntimeActivationAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_RUNTIME_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [SALES_RUNTIME_ACTIVATE, SALES_RUNTIME_DEACTIVATE];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesRuntimeActivationService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return SALES_RUNTIME_CONFIGURE;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    try {
      const row = await this.service.row(trx, input.actor, input.subjectId);
      return {
        companyId: row.company_id,
        versionNo: row.version_no,
        scope: { scopeType: 'COMPANY' as const, scopeId: row.company_id },
        data: row,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  private async visible(context: ApprovalAdapterContext, proposal?: JsonValue) {
    const access = this.service.pricing.access;
    if (await access.hasPermission(context.actor, SALES_RUNTIME_CONFIGURE, context.transaction))
      return true;
    const roles = (await access.roles(context.actor, context.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    if (!roles.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${SALES_RUNTIME_SUBJECT} AND r.subject_id=${context.subjectId}::uuid
      AND step->>'approver_role_id' IN (${sql.join(roles)}) ${proposal === undefined ? sql`` : sql`AND r.proposed_payload_json=${JSON.stringify(proposal)}::jsonb`} LIMIT 1`.execute(
          context.transaction,
        )
      ).rows.length,
    );
  }
  authorizeSubjectRead(context: ApprovalAdapterContext) {
    return this.visible(context);
  }
  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    return Promise.resolve(salesRuntimeActivationProposal.parse(proposal));
  }
  async validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1)
      throw new AppError(409, 'STATE_CONFLICT', 'Versi payload aktivasi tidak didukung.');
    const proposal = salesRuntimeActivationProposal.parse(input),
      row = context.subject.data as SalesRuntimeActivationRow;
    const target = context.actionCode === SALES_RUNTIME_ACTIVATE;
    if (
      proposal.target_active !== target ||
      row.active === target ||
      row.deactivation_request_id !== null
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Status aktivasi berbeda dari pengajuan.');
    if (
      manualProposalHash(proposal) !==
      manualProposalHash(this.service.payload(row, target, proposal.reason))
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Nilai aktivasi berubah dari snapshot.');
    if (target) await this.service.validateActivation(context.transaction, row);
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
      throw new AppError(409, 'STATE_CONFLICT', 'Kondisi policy aktivasi belum didukung.');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as SalesRuntimeActivationRow;
    return Promise.resolve({
      id: row.id,
      mode: row.mode,
      calculation_profile: row.calculation_profile,
      order_prefix: row.order_prefix,
      invoice_prefix: row.invoice_prefix,
      active: row.active,
      version_no: row.version_no,
    });
  }
  async renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    if (!(await this.visible(context, proposal)))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan aktivasi tidak tersedia.');
    return proposal;
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.service.lockCompany(context.transaction, context.actor.companyId);
    await this.service.row(context.transaction, context.actor, context.subjectId, true);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    input: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, input, version);
    const proposal = salesRuntimeActivationProposal.parse(input),
      before = context.subject.data as SalesRuntimeActivationRow;
    const request = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_requests WHERE company_id=${context.actor.companyId}
      AND subject_type=${SALES_RUNTIME_SUBJECT} AND subject_id=${context.subjectId}::uuid AND action_code=${context.actionCode}
      AND status='PENDING' AND proposed_payload_json=${JSON.stringify(proposal)}::jsonb FOR SHARE`.execute(
        context.transaction,
      )
    ).rows[0];
    if (!request)
      throw new AppError(409, 'STATE_CONFLICT', 'Pengajuan F0-B canonical tidak tersedia.');
    if (proposal.target_active)
      await sql`UPDATE sales_runtime_activations SET active=true,approval_request_id=${request.id},version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
        WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid`.execute(
        context.transaction,
      );
    else
      await sql`UPDATE sales_runtime_activations SET active=false,deactivation_request_id=${request.id},version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
        WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid`.execute(
        context.transaction,
      );
    const after = await this.service.row(context.transaction, context.actor, context.subjectId);
    return {
      subject: { ...context.subject, versionNo: after.version_no, data: after },
      safeResult: { id: after.id, active: after.active, version_no: after.version_no },
      audit: {
        action: context.actionCode,
        before: { id: before.id, active: before.active, version_no: before.version_no },
        after: {
          id: after.id,
          active: after.active,
          version_no: after.version_no,
          reason: proposal.reason,
        },
      },
      event: {
        aggregateType: SALES_RUNTIME_SUBJECT,
        aggregateId: after.id,
        eventType: 'sales.runtime_activation.changed',
        payload: { active: after.active, version_no: after.version_no },
      },
    };
  }
}
