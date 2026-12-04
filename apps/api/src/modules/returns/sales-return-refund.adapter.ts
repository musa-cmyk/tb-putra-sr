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
import { SALES_RETURN_READ } from './sales-return.service.js';
import {
  type RefundTransferRow,
  type SalesReturnRefundService,
  REFUND_ACTION,
  REFUND_SUBJECT,
} from './sales-return-refund.service.js';
import { SALES_RETURN_SETTLE } from './sales-return-settle.service.js';

// RFD-01 (Owner decision 2026-11-26: transfer/QRIS money goes back by transfer, approved by the
// Pemeriksa): F0-B subject adapter for a transfer refund request. The cashier (maker,
// return.sales.settle) requests; an independent checker approves; activation only marks it
// APPROVED, the Owner/Finance then records the transfer. Nothing moves here.
export class SalesReturnRefundAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = REFUND_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [REFUND_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesReturnRefundService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return SALES_RETURN_SETTLE;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as RefundTransferRow;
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
  // The requester sees their own request; a checker needs return read access in the branch.
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.access;
    if (context.actor.userId === row.requested_by) return true;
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
    if (
      version !== 1 ||
      hash(proposal) !== hash(await this.canonicalizeProposal(context, proposal))
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Sisa utang faktur berubah sejak transfer balik diajukan; minta kasir mengajukan ulang.',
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
        action: 'sales.return.refund_transfer.approved',
        before: { status: 'REQUESTED' },
        after: safe,
      },
      event: {
        aggregateType: 'sales_return',
        aggregateId: (safe.sales_return_id as string | undefined) ?? context.subjectId,
        eventType: 'sales.return.refund_transfer.approved',
        payload: safe,
      },
    };
  }
}
