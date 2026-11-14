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
import { salesManualPermissions } from './sales-manual-permissions.js';
import {
  type SalesManualLimitService,
  SALES_LIMIT_SUBJECT,
  SALES_LIMIT_ACTIVATE,
  SALES_LIMIT_DEACTIVATE,
  salesLimitProposal,
  type SalesLimitRow,
} from './sales-manual-limit.service.js';

export class SalesManualLimitApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_LIMIT_SUBJECT;
  readonly module = 'pricing';
  readonly supportedActionCodes = [SALES_LIMIT_ACTIVATE, SALES_LIMIT_DEACTIVATE];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesManualLimitService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return salesManualPermissions.LIMIT_MANAGE;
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
        scope:
          row.scope_type === 'BRANCH'
            ? { scopeType: 'BRANCH' as const, scopeId: row.scope_id, branchId: row.scope_id }
            : { scopeType: 'COMPANY' as const, scopeId: row.company_id },
        data: row,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  private async visible(context: ApprovalAdapterContext, proposal?: JsonValue) {
    const access = this.service.pricing.access;
    if (
      await access.hasPermission(
        context.actor,
        salesManualPermissions.LIMIT_MANAGE,
        context.transaction,
      )
    )
      return true;
    const roles = (await access.roles(context.actor, context.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    if (!roles.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${SALES_LIMIT_SUBJECT} AND r.subject_id=${context.subjectId}::uuid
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
    return Promise.resolve(salesLimitProposal.parse(proposal));
  }
  async validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1)
      throw new AppError(409, 'STATE_CONFLICT', 'Versi payload limit tidak didukung.');
    const proposal = salesLimitProposal.parse(input),
      row = context.subject.data as SalesLimitRow;
    const target = context.actionCode === SALES_LIMIT_ACTIVATE;
    if (
      proposal.target_active !== target ||
      row.active === target ||
      row.deactivation_request_id !== null
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Status konfigurasi berbeda dari pengajuan.');
    if (
      manualProposalHash(proposal) !==
      manualProposalHash(this.service.payload(row, target, proposal.reason))
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Nilai konfigurasi berubah dari snapshot.');
    if (target) {
      const now = (
        await sql<{ at: Date }>`SELECT clock_timestamp() at`.execute(context.transaction)
      ).rows[0]!.at.toISOString();
      if (row.effective_from < now)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Konfigurasi tidak dapat diaktifkan berlaku surut; buat draft baru.',
        );
    }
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
      throw new AppError(409, 'STATE_CONFLICT', 'Kondisi policy limit belum didukung.');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as SalesLimitRow;
    return Promise.resolve({
      id: row.id,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      active: row.active,
      version_no: row.version_no,
    });
  }
  async renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    if (!(await this.visible(context, proposal)))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan konfigurasi tidak tersedia.');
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
    const proposal = salesLimitProposal.parse(input),
      before = context.subject.data as SalesLimitRow;
    const request = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_requests WHERE company_id=${context.actor.companyId}
      AND subject_type=${SALES_LIMIT_SUBJECT} AND subject_id=${context.subjectId}::uuid AND action_code=${context.actionCode}
      AND status='PENDING' AND proposed_payload_json=${JSON.stringify(proposal)}::jsonb FOR SHARE`.execute(
        context.transaction,
      )
    ).rows[0];
    if (!request)
      throw new AppError(409, 'STATE_CONFLICT', 'Pengajuan F0-B canonical tidak tersedia.');
    if (proposal.target_active)
      await sql`UPDATE sales_manual_limits SET active=true,approval_request_id=${request.id},version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
        WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}::uuid`.execute(
        context.transaction,
      );
    else
      await sql`UPDATE sales_manual_limits SET active=false,deactivation_request_id=${request.id},version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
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
        aggregateType: SALES_LIMIT_SUBJECT,
        aggregateId: after.id,
        eventType: 'sales.manual_limit.changed',
        payload: { active: after.active, version_no: after.version_no },
      },
    };
  }
}
