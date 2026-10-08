import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
  type ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import { conflict, json, type PurchasingTransaction } from './purchasing-kernel.service.js';
import type { ActorContext } from '../../common/contracts.js';

@Injectable()
export class PurchaseOrderApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = 'purchase.order';
  readonly module = 'purchasing';
  readonly supportedActionCodes = ['purchase.order.approve'];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly domainCancellationPermission = 'purchase.order.cancel';
  constructor(
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly orders: PurchaseOrderService,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }
  makerPermission(): string {
    return 'purchase.order.submit';
  }
  supportsPayloadSchemaVersion(_action: string, version: number): boolean {
    return version === 1;
  }
  async readSubject(
    trx: PurchasingTransaction,
    input: { actor: ActorContext; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    const rows = await sql<{
      id: string;
      company_id: string;
      branch_id: string;
      warehouse_id: string;
      status: string;
      version_no: number;
      approval_status: string | null;
    }>`SELECT p.*,r.status AS approval_status FROM purchase_orders p LEFT JOIN approval_requests r ON r.company_id=p.company_id AND r.id=p.approval_request_id WHERE p.company_id=${input.actor.companyId} AND p.id=${input.subjectId}`.execute(
      trx,
    );
    const row = rows.rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo:
        row.status === 'REQUESTED' && ['PENDING', 'IN_REVIEW'].includes(row.approval_status ?? '')
          ? row.version_no - 1
          : row.version_no,
      scope: {
        scopeType: 'WAREHOUSE',
        scopeId: row.warehouse_id,
        branchId: row.branch_id,
        warehouseId: row.warehouse_id,
      },
      data: row,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    return this.orders.kernel.access.isContextAllowed(
      await this.orders.kernel.access.scopes(context.actor, context.transaction),
      context.actor.companyId,
      context.subject.scope.branchId,
      context.subject.scope.warehouseId,
    );
  }
  async canonicalizeProposal(
    context: ApprovalAdapterContext,
    proposal: unknown,
  ): Promise<JsonValue> {
    void proposal;
    return this.orders.snapshot(context.transaction, context.actor, context.subjectId);
  }
  async validateProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<void> {
    if (
      version !== 1 ||
      this.orders.kernel.idempotency.requestHash(proposal) !==
        this.orders.kernel.idempotency.requestHash(
          await this.canonicalizeProposal(context, proposal),
        )
    )
      conflict('PO commercial snapshot changed');
    const row = await this.orders.row(context.transaction, context.actor, context.subjectId);
    if (!['DRAFT', 'RETURNED', 'REQUESTED'].includes(row.status))
      conflict('PO is not eligible for approval');
    await this.orders.validateMasters(context.transaction, context.actor, context.subjectId);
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
  async safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = await this.orders.row(context.transaction, context.actor, context.subjectId);
    return {
      id: row.id,
      document_no: row.document_no!,
      status: row.status,
      version_no: row.version_no,
      grand_total: row.grand_total!,
    };
  }
  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    return Promise.resolve(proposal);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await this.orders.row(context.transaction, context.actor, context.subjectId, true);
  }
  private async transition(
    context: ApprovalAdapterContext,
    status: 'APPROVED' | 'RETURNED',
    approvalRequestId?: string,
    comment?: string,
  ): Promise<ApprovalSubjectActivationResult> {
    const row = await this.orders.row(context.transaction, context.actor, context.subjectId, true);
    if (
      row.status !== 'REQUESTED' ||
      (approvalRequestId && row.approval_request_id !== approvalRequestId)
    )
      conflict('PO approval lineage is stale');
    await sql`UPDATE purchase_orders SET status=${status},version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId} WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}`.execute(
      context.transaction,
    );
    const subject = (await this.readSubject(context.transaction, {
      actor: context.actor,
      subjectId: context.subjectId,
    }))!;
    const evidence = json({
      id: row.id,
      status,
      approval_request_id: row.approval_request_id,
      comment: comment ?? null,
      version_no: subject.versionNo,
    });
    return {
      subject,
      safeResult: evidence,
      audit: {
        action: status === 'APPROVED' ? 'purchase.order.approved' : 'purchase.order.returned',
        after: evidence,
      },
      event: {
        aggregateType: 'purchase.order',
        aggregateId: row.id,
        eventType: status === 'APPROVED' ? 'purchase.order.approved' : 'purchase.order.returned',
        payload: evidence as Record<string, JsonValue>,
      },
    };
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    return this.transition(context, 'APPROVED');
  }
  projectReturnedOutcome(
    context: ApprovalAdapterContext,
    input: { approvalRequestId: string; comment: string },
  ): Promise<ApprovalSubjectActivationResult> {
    return this.transition(context, 'RETURNED', input.approvalRequestId, input.comment);
  }
}
