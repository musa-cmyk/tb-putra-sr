import type { OnModuleInit } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectAdapterRegistry,
  ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import {
  type SalesReturnRow,
  type SalesReturnService,
  SALES_RETURN_ACTION,
  SALES_RETURN_READ,
  SALES_RETURN_SUBJECT,
} from './sales-return.service.js';

// RET-03 (Owner decision 2026-11-26: every sales return is approved by the Pemeriksa, from Rp 0,
// never by the requester): F0-B subject adapter. The counter (maker, return.sales.create)
// requests; an independent checker named by the approval policy approves; activation lets the
// goods be received back. Nothing moves stock or money here (BR-10.01).
export class SalesReturnAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_RETURN_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [SALES_RETURN_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesReturnService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return SALES_RETURN_ACTION;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as SalesReturnRow;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    try {
      const row = await this.service.row(trx, input.actor.companyId, input.subjectId);
      return {
        companyId: row.company_id,
        versionNo: row.version_no,
        scope: { scopeType: 'BRANCH', scopeId: row.branch_id, branchId: row.branch_id },
        data: JSON.parse(JSON.stringify(row)) as JsonValue,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  // The requester sees their own return; a checker needs return read access in the branch.
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.access;
    if (context.actor.userId === row.created_by) return true;
    if (
      !(await access.hasPermission(context.actor, SALES_RETURN_READ, context.transaction)) &&
      !(await access.hasPermission(context.actor, 'sales.order.read', context.transaction))
    )
      return false;
    return access.isContextAllowed(
      await access.scopes(context.actor, context.transaction),
      context.actor.companyId,
      row.branch_id,
    );
  }
  async canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown) {
    void proposal;
    return this.service.canonical(context.transaction, this.row(context));
  }
  async validateProposal(context: ApprovalAdapterContext, proposal: JsonValue, version: number) {
    const hash = this.service.idempotency.requestHash.bind(this.service.idempotency);
    const row = this.row(context);
    if (
      version !== 1 ||
      hash(proposal) !== row.snapshot_hash ||
      hash(await this.canonicalizeProposal(context, proposal)) !== row.snapshot_hash
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Faktur berubah sejak retur diajukan; minta kasir mengajukan ulang.',
      );
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    return Promise.resolve(
      condition !== null &&
        typeof condition === 'object' &&
        !Array.isArray(condition) &&
        Object.keys(condition).length === 0,
    );
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    return this.service.describe(context.transaction, this.row(context));
  }
  renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    void proposal;
    return this.service.describe(context.transaction, this.row(context));
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.service.lock(context.transaction, context.actor.companyId, context.subjectId);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    const result = await this.service.activate(
      context.transaction,
      context.actor,
      context.subjectId,
    );
    const subject = (await this.readSubject(context.transaction, {
      actor: context.actor,
      subjectId: context.subjectId,
    }))!;
    const safe = JSON.parse(JSON.stringify(result)) as Record<string, JsonValue>;
    return {
      subject,
      safeResult: safe,
      audit: {
        action: 'sales.return.approved',
        before: { status: 'REQUESTED' },
        after: safe,
      },
      event: {
        aggregateType: 'sales_return',
        aggregateId: context.subjectId,
        eventType: 'sales.return.approved',
        payload: safe,
      },
    };
  }
}
