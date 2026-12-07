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
  type CustomerDepositWithdrawalService,
  type WithdrawalRow,
  WITHDRAW,
  WITHDRAW_SUBJECT,
} from './customer-deposit-withdrawal.service.js';

// DEP-03 (Owner 2026-12-06): F0-B subject adapter for a deposit withdrawal. The cashier (maker,
// finance.deposit.withdraw) requests; an independent Pemeriksa approves; activation only marks it
// APPROVED. The money is paid afterwards, once. Nothing moves here.
export class CustomerDepositWithdrawalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = WITHDRAW_SUBJECT;
  readonly module = 'finance';
  readonly supportedActionCodes = [WITHDRAW];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: CustomerDepositWithdrawalService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return WITHDRAW;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as WithdrawalRow;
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
  // The requester sees their own request; a checker needs deposit read access in the branch.
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.access;
    if (context.actor.userId === row.requested_by) return true;
    if (!(await access.hasPermission(context.actor, 'finance.deposit.read', context.transaction)))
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
        'Penarikan berubah sejak diajukan; minta kasir mengajukan ulang.',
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
        action: 'finance.deposit.withdrawal_approved',
        before: { status: 'REQUESTED' },
        after: safe,
      },
      event: {
        aggregateType: 'customer',
        aggregateId: (context.subject.data as WithdrawalRow).customer_id,
        eventType: 'finance.deposit.withdrawal_approved',
        payload: safe,
      },
    };
  }
}
