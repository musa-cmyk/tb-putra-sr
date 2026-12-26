import type { OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import type {
  ApprovalSubjectAdapterRegistry,
  ApprovalSubjectAdapter,
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { manualProposalHash } from '../pricing/manual-price.contract.js';
import { salesManualPermissions } from './sales-manual-permissions.js';
import { authorizeSalesManualPosOperation } from './sales-manual-pos-authority.js';
import {
  SALES_MANUAL_SUBJECT,
  SALES_MANUAL_ACTION,
  type SalesManualPriceService,
  type SalesManualProposalRow,
} from './sales-manual-price.service.js';

const payloadSchema = z
  .object({
    proposal_id: z.string().uuid(),
    snapshot_hash: z.string().regex(/^[a-f0-9]{64}$/),
    snapshot: z.record(z.string(), z.unknown()),
  })
  .strict();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
export class SalesManualPriceApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SALES_MANUAL_SUBJECT;
  readonly module = 'sales';
  readonly supportedActionCodes = [SALES_MANUAL_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SalesManualPriceService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return salesManualPermissions.PRICE_OVERRIDE;
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  private row(context: ApprovalAdapterContext) {
    return context.subject.data as SalesManualProposalRow;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    try {
      const row = await this.service.proposal(trx, input.actor, input.subjectId);
      // Baca versi tanpa shared order lock. acquireSubjectLock memegang FOR UPDATE
      // sebelum revalidasi final sehingga dua proposal tidak berebut upgrade lock.
      const order = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM sales_orders WHERE company_id=${input.actor.companyId} AND id=${row.sales_order_id}`.execute(
          trx,
        )
      ).rows[0];
      if (!order) return null;
      return {
        companyId: row.company_id,
        versionNo: order.version_no,
        scope: {
          scopeType: 'COUNTER' as const,
          scopeId: row.counter_id,
          branchId: row.branch_id,
          warehouseId: row.warehouse_id,
          counterId: row.counter_id,
        },
        data: row,
      };
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return null;
      throw error;
    }
  }
  private async assigned(context: ApprovalAdapterContext, proposal?: JsonValue) {
    const access = this.service.pricing.access;
    if (
      !(await access.hasPermission(
        context.actor,
        salesManualPermissions.BELOW_MINIMUM_APPROVE,
        context.transaction,
      ))
    )
      return false;
    const roles = (await access.roles(context.actor, context.transaction)).flatMap((role) =>
      typeof role.id === 'string' ? [role.id] : [],
    );
    if (!roles.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${SALES_MANUAL_SUBJECT} AND r.subject_id=${context.subjectId}
      AND step->>'approver_role_id' IN (${sql.join(roles)}) ${proposal === undefined ? sql`` : sql`AND r.proposed_payload_json=${JSON.stringify(proposal)}::jsonb`} LIMIT 1`.execute(
          context.transaction,
        )
      ).rows.length,
    );
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = this.row(context),
      access = this.service.pricing.access;
    if (
      row.created_by === context.actor.userId &&
      (await access.hasPermission(context.actor, 'sales.order.read', context.transaction)) &&
      (await access.hasPermission(
        context.actor,
        salesManualPermissions.PRICE_OVERRIDE,
        context.transaction,
      ))
    )
      return true;
    return row.created_by !== context.actor.userId && (await this.assigned(context));
  }
  private canonical(row: SalesManualProposalRow) {
    return json({
      proposal_id: row.id,
      snapshot_hash: row.snapshot_hash,
      snapshot: row.snapshot_json,
    });
  }
  canonicalizeProposal(context: ApprovalAdapterContext, input: unknown): Promise<JsonValue> {
    const row = this.row(context),
      proposal = payloadSchema.parse(input);
    if (
      row.created_by !== context.actor.userId ||
      row.maker_session_id !== context.actor.sessionId ||
      row.maker_security_epoch !== context.actor.securityEpoch
    )
      throw new AppError(403, 'FORBIDDEN', 'Maker/sesi proposal yang sama diperlukan.');
    if (manualProposalHash(proposal) !== manualProposalHash(this.canonical(row)))
      throw new AppError(409, 'VERSION_CONFLICT', 'Payload berbeda dari snapshot canonical.');
    return Promise.resolve(this.canonical(row));
  }
  async validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1)
      throw new AppError(409, 'STATE_CONFLICT', 'Versi proposal harga tidak didukung.');
    const row = this.row(context),
      payload = payloadSchema.parse(input);
    if (manualProposalHash(payload) !== manualProposalHash(this.canonical(row)))
      throw new AppError(409, 'VERSION_CONFLICT', 'Snapshot proposal berbeda.');
    if (!row.snapshot_json.approval_required)
      throw new AppError(409, 'STATE_CONFLICT', 'F0-B khusus ini hanya untuk harga bawah minimum.');
    if (context.actor.userId !== row.created_by || context.ownerDirect)
      await authorizeSalesManualPosOperation(
        context.transaction,
        context.actor,
        this.service.pricing.access,
        this.service.runtime,
        this.service.context(row),
        'BELOW_MINIMUM_APPROVE',
      );
    await this.service.fresh(context.transaction, row, context.actor.requestId);
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
    condition: JsonValue,
  ) {
    if (
      condition === null ||
      Array.isArray(condition) ||
      typeof condition !== 'object' ||
      Object.keys(condition).some((key) => key !== 'below_minimum') ||
      ('below_minimum' in condition && condition.below_minimum !== true)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Kondisi policy harga manual tidak didukung.');
    const payload = payloadSchema.parse(proposal);
    return Promise.resolve(payload.snapshot.approval_required === true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = this.row(context);
    return Promise.resolve({
      proposal_id: row.id,
      order_id: row.sales_order_id,
      order_version: row.order_version,
      line_count: row.snapshot_json.lines.length,
    });
  }
  async renderSafeProposedChange(context: ApprovalAdapterContext, proposal: JsonValue) {
    const row = this.row(context);
    if (row.created_by !== context.actor.userId && (await this.assigned(context, proposal)))
      return proposal;
    if (row.created_by === context.actor.userId && (await this.authorizeSubjectRead(context))) {
      if (
        await this.service.pricing.access.hasPermission(
          context.actor,
          'master.price_list.read',
          context.transaction,
        )
      )
        return proposal;
      return json(this.service.safe(row));
    }
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan harga tidak tersedia.');
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.service.lockOrder(
      context.transaction,
      context.actor,
      this.row(context).sales_order_id,
    );
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    input: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, input, version);
    const row = this.row(context);
    if (context.actor.userId === row.created_by && !context.ownerDirect)
      throw new AppError(403, 'FORBIDDEN', 'Maker tidak boleh menjadi checker proposal harga.');
    const approval = (
      await sql<{
        request_id: string;
        action_id: string;
      }>`SELECT r.id request_id,a.id action_id FROM approval_requests r
      JOIN approval_actions a ON a.company_id=r.company_id AND a.approval_request_id=r.id
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${SALES_MANUAL_SUBJECT} AND r.subject_id=${row.id}
      AND r.action_code=${SALES_MANUAL_ACTION} AND r.status='PENDING' AND r.proposed_payload_json=${JSON.stringify(input)}::jsonb
      AND a.actor_id=${context.actor.userId} AND a.action='APPROVE' AND a.step_no=r.current_step_no ORDER BY a.request_version_after DESC LIMIT 1`.execute(
        context.transaction,
      )
    ).rows[0];
    if (!approval)
      throw new AppError(409, 'STATE_CONFLICT', 'Action F0-B canonical belum tersedia.');
    const receipt = await this.service.writeApplied(
      context.transaction,
      context.actor,
      row.id,
      approval,
    );
    return {
      subject: { ...context.subject, versionNo: receipt.version_no },
      safeResult: json(receipt),
      audit: {
        action: SALES_MANUAL_ACTION,
        before: { order_id: row.sales_order_id, version_no: row.order_version },
        after: json(receipt),
      },
      event: {
        aggregateType: 'sales_order',
        aggregateId: row.sales_order_id,
        eventType: 'sales.manual_price.applied',
        payload: json(receipt) as Record<string, JsonValue>,
      },
    };
  }
}
