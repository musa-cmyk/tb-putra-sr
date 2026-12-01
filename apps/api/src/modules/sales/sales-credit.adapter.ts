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
  type SalesCreditOverrideRow,
  type SalesCreditService,
  SALES_CREDIT_ACTION,
  SALES_CREDIT_SUBJECT,
} from './sales-credit.service.js';

// CRD-01b: F0-B subject adapter for the credit override (BR-03.09/03.11). The cashier (maker,
// sales.order.credit_override) requests; an independent checker named by the policy approves;
// activation makes the override usable for this one sale until the end of the day.
export class SalesCreditOverrideAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_CREDIT_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [SALES_CREDIT_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesCreditService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return SALES_CREDIT_ACTION;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as SalesCreditOverrideRow;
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
        scope: {
          scopeType: 'COUNTER',
          scopeId: row.counter_id,
          branchId: row.branch_id,
          counterId: row.counter_id,
        },
        data: JSON.parse(JSON.stringify(row)) as JsonValue,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  // The maker sees their own request; a checker needs Sales read access to the sale's branch.
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.access;
    if (context.actor.userId === row.requested_by) return true;
    if (!(await access.hasPermission(context.actor, 'sales.order.read', context.transaction)))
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
        'Penjualan atau utang pelanggan berubah sejak diajukan; minta kasir mengajukan ulang.',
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
  // Plain-language summary for the Pemeriksa; the hashed payload itself carries only ids.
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
        action: 'sales.credit_override.approved',
        before: { status: 'REQUESTED' },
        after: safe,
      },
      // Workflow 03-B §16 event catalog: credit_override.approved.
      event: {
        aggregateType: 'sales_order',
        aggregateId: result.sales_order_id,
        eventType: 'credit_override.approved',
        payload: safe,
      },
    };
  }
}
