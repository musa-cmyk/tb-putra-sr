import type { OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import type {
  ApprovalSubjectAdapter,
  ApprovalSubjectAdapterRegistry,
  ApprovalAdapterContext,
} from '../approvals/approval-subject-adapter.js';
import { manualProposalHash } from '../pricing/manual-price.contract.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import {
  authorizeSalesApprovalConfirmation,
  readSalesConfirmGrant,
} from './sales-confirm-authority.js';
import { randomUUID } from 'node:crypto';
import { authorizeSalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesManualPosOperation } from './sales-manual-pos-authority.js';
import {
  type SalesOrderApprovalService,
  SALES_ORDER_APPROVAL_SUBJECT,
  SALES_ORDER_APPROVAL_ACTION,
  type SalesApprovalAttempt,
} from './sales-order-approval.service.js';

export class SalesOrderApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_ORDER_APPROVAL_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [SALES_ORDER_APPROVAL_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly domainCancellationPermission = 'sales.order.confirm';
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesOrderApprovalService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'sales.order.confirm';
  }
  supportsPayloadSchemaVersion(_action: string, v: number) {
    return v === 1;
  }
  private row(c: ApprovalAdapterContext) {
    return c.subject.data as SalesApprovalAttempt;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    try {
      const a = await this.service.row(trx, input.actor, input.subjectId);
      return {
        companyId: a.company_id,
        versionNo: a.version_no,
        scope: {
          scopeType: 'COUNTER' as const,
          scopeId: a.counter_id,
          branchId: a.branch_id,
          warehouseId: a.warehouse_id,
          counterId: a.counter_id,
        },
        data: a,
      };
    } catch (e) {
      if (e instanceof AppError && e.status === 404) return null;
      throw e;
    }
  }
  async authorizeSubjectRead(c: ApprovalAdapterContext) {
    const a = this.row(c),
      access = this.service.access;
    if (!(await access.hasPermission(c.actor, 'sales.order.read', c.transaction))) return false;
    if (c.actor.userId === a.maker_id) return true;
    await this.checker(c);
    const roles = (await access.roles(c.actor, c.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    if (!roles.length) return false;
    return (
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step WHERE r.company_id=${c.actor.companyId} AND r.subject_type=${this.subjectType} AND r.action_code=${SALES_ORDER_APPROVAL_ACTION} AND r.subject_id=${a.id} AND step->>'approver_role_id' IN(${sql.join(roles)}) LIMIT 1`.execute(
          c.transaction,
        )
      ).rows.length > 0
    );
  }
  async canonicalizeProposal(c: ApprovalAdapterContext, p: unknown) {
    const a = this.row(c);
    if (
      c.actor.userId !== a.maker_id ||
      c.actor.sessionId !== a.maker_session_id ||
      c.actor.securityEpoch !== a.maker_security_epoch
    )
      throw new AppError(403, 'FORBIDDEN', 'Maker/sesi attempt yang sama diperlukan.');
    if (manualProposalHash(p) !== manualProposalHash(this.service.payload(a)))
      throw new AppError(409, 'VERSION_CONFLICT', 'Payload attempt berbeda dari server.');
    if (
      (
        await sql`SELECT attempt_id FROM sales_order_approval_bindings WHERE company_id=${c.actor.companyId} AND attempt_id=${a.id}`.execute(
          c.transaction,
        )
      ).rows.length
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Attempt sudah mempunyai request canonical. Revisi dan konfirmasikan pesanan untuk pengajuan baru.',
      );
    await this.service.fresh(c.transaction, c.actor, a);
    return this.service.payload(a);
  }
  async checker(c: ApprovalAdapterContext) {
    const a = this.row(c);
    if (c.actor.userId === a.maker_id && !c.ownerDirect)
      throw new AppError(403, 'FORBIDDEN', 'Checker harus berbeda dari maker.');
    await authorizeSalesPosContext(
      c.transaction,
      c.actor,
      this.service.access,
      this.service.manual.runtime,
      'sales.order.approve',
      this.service.context(a),
    );
    await authorizeSalesManualPosOperation(
      c.transaction,
      c.actor,
      this.service.access,
      this.service.manual.runtime,
      this.service.context(a),
      'BELOW_MINIMUM_APPROVE',
    );
    if (!(await this.service.access.hasPermission(c.actor, 'sales.order.read', c.transaction)))
      throw new AppError(403, 'FORBIDDEN', 'Izin baca pesanan diperlukan.');
  }
  async validateProposal(c: ApprovalAdapterContext, p: JsonValue, v: number) {
    const a = this.row(c);
    if (v !== 1 || manualProposalHash(p) !== manualProposalHash(this.service.payload(a)))
      throw new AppError(409, 'VERSION_CONFLICT', 'Payload atau versi pengajuan berbeda.');
    if (c.actor.userId !== a.maker_id) await this.checker(c);
    await this.service.fresh(c.transaction, c.actor, a);
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, _p: JsonValue, condition: JsonValue) {
    if (
      condition === null ||
      Array.isArray(condition) ||
      typeof condition !== 'object' ||
      Object.keys(condition).some((k) => k !== 'below_minimum') ||
      ('below_minimum' in condition && condition.below_minimum !== true)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Kondisi policy persetujuan pesanan tidak didukung.',
      );
    return Promise.resolve(true);
  }
  safeSubjectSummary(c: ApprovalAdapterContext) {
    const a = this.row(c);
    return Promise.resolve({
      attempt_id: a.id,
      order_id: a.sales_order_id,
      pending_version: a.pending_version,
    } as JsonValue);
  }
  async renderSafeProposedChange(c: ApprovalAdapterContext) {
    if (!(await this.authorizeSubjectRead(c)))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan tidak tersedia.');
    const a = this.row(c),
      p = await this.service.manual.proposal(c.transaction, c.actor, a.proposal_id);
    return c.actor.userId === a.maker_id
      ? ({
          attempt_id: a.id,
          order_id: a.sales_order_id,
          pending_version: a.pending_version,
          proposal: this.service.manual.safe(p),
        } as unknown as JsonValue)
      : ({
          attempt_id: a.id,
          order_id: a.sales_order_id,
          pending_version: a.pending_version,
          proposal_id: p.id,
          snapshot: p.snapshot_json,
        } as unknown as JsonValue);
  }
  async acquireSubjectLock(c: ApprovalAdapterContext) {
    await this.service.manual.lockOrder(c.transaction, c.actor, this.row(c).sales_order_id);
  }
  async activateApprovedProposal(c: ApprovalAdapterContext, p: JsonValue, v: number) {
    await this.validateProposal(c, p, v);
    await this.checker(c);
    const a = this.row(c),
      fresh = await this.service.fresh(c.transaction, c.actor, a);
    const binding = (
      await sql<{
        id: string;
        action_id: string;
      }>`SELECT r.id,x.id action_id FROM sales_order_approval_bindings b JOIN approval_requests r ON r.company_id=b.company_id AND r.id=b.approval_request_id JOIN approval_actions x ON x.company_id=r.company_id AND x.approval_request_id=r.id WHERE b.company_id=${c.actor.companyId} AND b.attempt_id=${a.id} AND r.status IN('PENDING','IN_REVIEW') AND r.subject_type=${this.subjectType} AND r.subject_id=${a.id} AND r.subject_version_no=${a.pending_version} AND x.action='APPROVE' AND x.actor_id=${c.actor.userId} AND x.step_no=r.current_step_no AND x.request_version_before=r.version_no ORDER BY x.request_version_after DESC LIMIT 1`.execute(
        c.transaction,
      )
    ).rows[0];
    if (!binding)
      throw new AppError(409, 'STATE_CONFLICT', 'Action approval canonical belum tersedia.');
    const grant = await authorizeSalesApprovalConfirmation(
      c.transaction,
      c.actor,
      this.service.access,
      this.service.manual.runtime,
      this.service.context(a),
      a.sales_order_id,
    );
    const plan = await this.service.reservations.plan(
      grant,
      c.transaction,
      fresh.o.fulfillment_type,
      fresh.sources.lines,
    );
    const receipt = await this.service.outcome(
      c.transaction,
      c.actor,
      a,
      binding.id,
      'APPROVE',
      'Persetujuan canonical harga bawah minimum',
      { snapshot: fresh.snapshot, sources: fresh.sources, approval_action_id: binding.action_id },
      {
        grand_total: fresh.snapshot.totals.grand_total,
        reservation_ids: plan?.reservations.map((r) => r.id) ?? [],
        fulfillment_type: fresh.o.fulfillment_type,
        manual_price_applied: true,
      },
    );
    const witness = {
      classification: 'LOCAL025_SYNTHETIC_APPROVED',
      context: this.service.context(a),
      actor: {
        user_id: c.actor.userId,
        session_id: c.actor.sessionId,
        security_epoch: c.actor.securityEpoch,
      },
      order_version: a.pending_version,
      as_of: readSalesConfirmGrant(grant, c.transaction).asOf,
      approval_attempt_id: a.id,
      approval_request_id: binding.id,
      manual_approval_snapshot: fresh.snapshot,
      reservation_policy: plan?.policy ?? null,
      reservations: plan?.reservations ?? [],
      sources: fresh.sources,
    };
    await sql`INSERT INTO sales_order_confirmations(id,company_id,sales_order_id,order_version_before,order_version_after,actor_id,actor_session_id,snapshot_json,snapshot_hash,result_json) VALUES(${randomUUID()},${c.actor.companyId},${a.sales_order_id},${a.pending_version},${receipt.version_no},${c.actor.userId},${c.actor.sessionId},${JSON.stringify(witness)}::jsonb,${manualProposalHash(witness)},${JSON.stringify(receipt)}::jsonb)`.execute(
      c.transaction,
    );
    if (plan) await this.service.reservations.reserve(grant, c.transaction, plan);
    for (const [i, line] of fresh.snapshot.lines.entries()) {
      const tax = fresh.snapshot.totals.lines[i]!,
        discount = formatted(
          scaled(line.calculation.line_discount_amount, 2) +
            scaled(line.calculation.invoice_discount_allocated_amount, 2),
          2,
        );
      await sql`UPDATE sales_order_items SET list_price=${line.original.selling_price},selling_price=${line.proposed_price},minimum_price_snapshot=${line.original.minimum_price},discount_amount=${discount},tax_amount=${tax.tax_amount},line_total=${tax.line_total} WHERE company_id=${c.actor.companyId} AND sales_order_id=${a.sales_order_id} AND id=${line.line_id}`.execute(
        c.transaction,
      );
    }
    const t = fresh.snapshot.totals;
    await sql`UPDATE sales_orders SET status='APPROVED',subtotal=${t.subtotal},discount_total=${t.discount_total},tax_total=${t.tax_total},fee_total=${t.fee_total},rounding_adjustment=${t.rounding_adjustment},grand_total=${t.grand_total},version_no=${receipt.version_no},updated_by=${c.actor.userId},updated_at=now() WHERE company_id=${c.actor.companyId} AND id=${a.sales_order_id} AND version_no=${a.pending_version}`.execute(
      c.transaction,
    );
    return this.service.activation(c, a, receipt, 'sales.order.approved');
  }
  async projectReturnedOutcome(
    c: ApprovalAdapterContext,
    input: { approvalRequestId: string; comment: string },
  ) {
    await this.checker(c);
    const a = this.row(c);
    const binding = (
      await sql`SELECT b.attempt_id FROM sales_order_approval_bindings b JOIN approval_requests r ON r.company_id=b.company_id AND r.id=b.approval_request_id JOIN approval_actions x ON x.company_id=r.company_id AND x.approval_request_id=r.id WHERE b.company_id=${c.actor.companyId} AND b.attempt_id=${a.id} AND b.approval_request_id=${input.approvalRequestId}::uuid AND r.status IN('PENDING','IN_REVIEW') AND x.action='RETURN' AND x.actor_id=${c.actor.userId} AND x.request_version_before=r.version_no`.execute(
        c.transaction,
      )
    ).rows;
    if (!binding.length)
      throw new AppError(409, 'STATE_CONFLICT', 'Action RETURN canonical belum tersedia.');
    const receipt = await this.service.outcome(
      c.transaction,
      c.actor,
      a,
      input.approvalRequestId,
      'RETURN',
      input.comment,
    );
    await sql`UPDATE sales_orders SET status='RETURNED',version_no=${receipt.version_no},updated_by=${c.actor.userId},updated_at=now() WHERE company_id=${c.actor.companyId} AND id=${a.sales_order_id}`.execute(
      c.transaction,
    );
    return this.service.activation(c, a, receipt, 'sales.order.returned');
  }
}
