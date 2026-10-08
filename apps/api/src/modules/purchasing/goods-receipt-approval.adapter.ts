import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
  type ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import { GoodsReceiptService } from './goods-receipt.service.js';
import {
  conflict,
  json,
  type PurchasingTransaction,
  type PurchasingRecord,
} from './purchasing-kernel.service.js';

@Injectable()
export class GoodsReceiptApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = 'purchase.goods_receipt';
  readonly module = 'purchasing';
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly supportedActionCodes = [
    'purchase.receipt.non_po',
    'purchase.receipt.over_receive',
    'purchase.receipt.reverse',
  ];
  constructor(
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly receipts: GoodsReceiptService,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }
  makerPermission(action: string): string {
    return action;
  }
  supportsPayloadSchemaVersion(_action: string, version: number): boolean {
    return version === 1;
  }
  async readSubject(
    trx: PurchasingTransaction,
    input: { actor: ActorContext; subjectId: string; actionCode: string },
  ): Promise<ApprovalSubjectState | null> {
    const reverse = input.actionCode === 'purchase.receipt.reverse';
    const row = reverse
      ? await this.receipts.counter(trx, input.actor, input.subjectId)
      : await this.receipts.row(trx, input.actor, input.subjectId);
    const receipt = reverse
      ? await this.receipts.row(trx, input.actor, row.goods_receipt_id as string)
      : await this.receipts.row(trx, input.actor, input.subjectId);
    const approval = row.approval_request_id
      ? await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE company_id=${input.actor.companyId} AND id=${row.approval_request_id}`.execute(
          trx,
        )
      : null;
    const pending =
      (reverse ? row.status === 'REQUESTED' : row.status === 'PENDING_APPROVAL') &&
      ['PENDING', 'IN_REVIEW'].includes(approval?.rows[0]?.status ?? '');
    return {
      companyId: input.actor.companyId,
      versionNo: pending ? row.version_no - 1 : row.version_no,
      scope: {
        scopeType: 'WAREHOUSE',
        scopeId: receipt.warehouse_id,
        branchId: receipt.branch_id,
        warehouseId: receipt.warehouse_id,
      },
      data: json(row),
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    return this.receipts.kernel.access.isContextAllowed(
      await this.receipts.kernel.access.scopes(context.actor, context.transaction),
      context.actor.companyId,
      context.subject.scope.branchId,
      context.subject.scope.warehouseId,
    );
  }
  canonicalizeProposal(context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    void proposal;
    return this.receipts.snapshot(
      context.transaction,
      context.actor,
      context.subjectId,
      context.actionCode === 'purchase.receipt.reverse',
    );
  }
  async validateProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<void> {
    if (
      version !== 1 ||
      this.receipts.kernel.idempotency.requestHash(proposal) !==
        this.receipts.kernel.idempotency.requestHash(
          await this.canonicalizeProposal(context, proposal),
        )
    )
      conflict('Receipt approval snapshot changed');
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
    return this.canonicalizeProposal(context, null);
  }
  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    return Promise.resolve(proposal);
  }
  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    const reverse = context.actionCode === 'purchase.receipt.reverse';
    const counter = reverse
      ? await this.receipts.counter(context.transaction, context.actor, context.subjectId)
      : null;
    const receipt = await this.receipts.row(
      context.transaction,
      context.actor,
      counter?.goods_receipt_id ?? context.subjectId,
    );
    if (receipt.purchase_order_id)
      await this.receipts.orders.row(
        context.transaction,
        context.actor,
        receipt.purchase_order_id,
        true,
      );
    await this.receipts.row(context.transaction, context.actor, receipt.id, true);
    if (counter) await this.receipts.counter(context.transaction, context.actor, counter.id, true);
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    let result: PurchasingRecord;
    if (context.actionCode === 'purchase.receipt.reverse')
      result = await this.receipts.activateReversal(
        context.transaction,
        context.actor,
        context.subjectId,
      );
    else {
      // Exception approval authorizes posting; physical stock changes only through the explicit POST command.
      const row = await this.receipts.row(context.transaction, context.actor, context.subjectId);
      if (row.status !== 'PENDING_APPROVAL') conflict('Receipt is not awaiting exception approval');
      await sql`UPDATE goods_receipts SET version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId} WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}`.execute(
        context.transaction,
      );
      result = json(
        await this.receipts.row(context.transaction, context.actor, context.subjectId),
      ) as PurchasingRecord;
    }
    const subject = (await this.readSubject(context.transaction, {
      actor: context.actor,
      subjectId: context.subjectId,
      actionCode: context.actionCode,
    }))!;
    // The engine has not yet advanced its request; activation nevertheless returns the actual new workflow version.
    subject.versionNo = Number(result.version_no);
    const action =
      context.actionCode === 'purchase.receipt.reverse'
        ? 'purchase.receipt.reversed'
        : 'purchase.receipt.exception_approved';
    return {
      subject,
      safeResult: result,
      audit: { action, after: result },
      event: {
        aggregateType: 'purchase.goods_receipt',
        aggregateId: context.subjectId,
        eventType: action,
        payload: result,
      },
    };
  }
}
