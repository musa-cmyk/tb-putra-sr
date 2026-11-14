import { randomUUID } from 'node:crypto';
import { transferTransitQuery } from './stock-transfer-evidence.js';
import { lockTransferPostingOrganizations } from './stock-transfer-organization-guard.js';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import {
  InventoryPostingService,
  type InventoryPostingCommand,
} from './inventory-posting.service.js';

export const TRANSFER_DISCREPANCY_SUBJECT_TYPE = 'inventory.stock_transfer_discrepancy';
export const TRANSFER_DISCREPANCY_ACTION = 'inventory.transfer.discrepancy.resolve';
export const TRANSFER_DISCREPANCY_SCHEMA_VERSION = 1;

interface Row {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  stock_transfer_item_id: string;
  category: string;
  quantity_base: string;
  reason_code_id: string;
  notes: string | null;
  status: string;
  approval_request_id: string | null;
  version_no: number;
  sku_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
  correlation_id: string;
}
interface Proposal {
  discrepancy_id: string;
  category: string;
  quantity_base: string;
  resolution_code: string;
}
function parse(value: JsonValue): Proposal {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AppError(409, 'STATE_CONFLICT', 'Discrepancy proposal is invalid');
  const row = value as Record<string, JsonValue>;
  if (
    typeof row.discrepancy_id !== 'string' ||
    typeof row.category !== 'string' ||
    typeof row.quantity_base !== 'string' ||
    typeof row.resolution_code !== 'string'
  )
    throw new AppError(409, 'STATE_CONFLICT', 'Discrepancy proposal is invalid');
  return row as unknown as Proposal;
}

@Injectable()
export class StockTransferDiscrepancyApprovalAdapter
  implements ApprovalSubjectAdapter, OnModuleInit
{
  readonly subjectType = TRANSFER_DISCREPANCY_SUBJECT_TYPE;
  readonly module = 'inventory';
  readonly supportedActionCodes = [TRANSFER_DISCREPANCY_ACTION] as const;
  readonly requiresSubjectVersion = true;
  constructor(
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
    private readonly posting: InventoryPostingService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'transfer.discrepancy.resolve';
  }
  supportsPayloadSchemaVersion(_a: string, v: number) {
    return v === TRANSFER_DISCREPANCY_SCHEMA_VERSION;
  }
  async readSubject(
    trx: Transaction<DatabaseSchema>,
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    const row = await this.row(trx, input.actor.companyId, input.subjectId);
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo: row.status === 'PENDING_APPROVAL' ? row.version_no - 1 : row.version_no,
      scope: {
        scopeType: 'WAREHOUSE',
        scopeId: row.source_warehouse_id,
        branchId: row.source_branch_id,
        warehouseId: row.source_warehouse_id,
      },
      data: row,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext) {
    const row = context.subject.data as Row;
    const scopes = await this.access.scopes(context.actor, context.transaction);
    return (
      this.access.isContextAllowed(
        scopes,
        row.company_id,
        row.source_branch_id,
        row.source_warehouse_id,
      ) &&
      this.access.isContextAllowed(
        scopes,
        row.company_id,
        row.destination_branch_id,
        row.destination_warehouse_id,
      )
    );
  }
  canonicalizeProposal(_c: ApprovalAdapterContext, v: unknown) {
    return Promise.resolve(v as JsonValue);
  }
  validateProposal(context: ApprovalAdapterContext, value: JsonValue, version: number) {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, version))
      throw new AppError(409, 'STATE_CONFLICT', 'Discrepancy proposal schema is unsupported');
    const p = parse(value),
      r = context.subject.data as Row;
    if (
      p.discrepancy_id !== r.id ||
      p.category !== r.category ||
      !this.sameDecimal(p.quantity_base, r.quantity_base) ||
      !['CONFIRM_SHORTAGE', 'ACCEPT_TO_QUARANTINE', 'RECORD_DISPOSITION'].includes(
        p.resolution_code,
      )
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Discrepancy proposal is stale or invalid');
    return Promise.resolve();
  }
  private sameDecimal(left: string, right: string): boolean {
    const normalize = (value: string) => value.replace(/(?:\.0+|(?:(\.\d*?)0+))$/u, '$1');
    return normalize(left) === normalize(right);
  }
  matchesPolicyCondition(_c: ApprovalAdapterContext, v: JsonValue, condition: JsonValue) {
    parse(v);
    if (!condition || typeof condition !== 'object' || Array.isArray(condition))
      throw new Error('invalid discrepancy policy condition');
    return Promise.resolve(Object.keys(condition).length === 0);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const r = context.subject.data as Row;
    return Promise.resolve({
      discrepancy_id: r.id,
      transfer_id: r.stock_transfer_id,
      category: r.category,
      quantity_base: r.quantity_base,
      status: r.status,
    });
  }
  renderSafeProposedChange(_c: ApprovalAdapterContext, v: JsonValue): Promise<JsonValue> {
    const p = parse(v);
    return Promise.resolve({ ...p });
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    const transfer = context.subject.data as Row;
    // Same order as request/receipt/complete: parent transfer, then discrepancy.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-transfer:${context.actor.companyId}:${transfer.stock_transfer_id}`},0))`.execute(
      context.transaction,
    );
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`transfer-discrepancy:${context.actor.companyId}:${context.subjectId}`},0))`.execute(
      context.transaction,
    );
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    const locked = await this.row(
      context.transaction,
      context.actor.companyId,
      context.subjectId,
      true,
    );
    if (!locked || locked.status !== 'PENDING_APPROVAL' || !locked.approval_request_id)
      throw new AppError(409, 'STATE_CONFLICT', 'Discrepancy is no longer awaiting approval');
    await this.validateProposal(
      { ...context, subject: { ...context.subject, data: locked } },
      value,
      version,
    );
    const p = parse(value);
    let postingId: string | null = null;
    const commands: InventoryPostingCommand[] = [];
    if (locked.category === 'SHORT_RECEIPT') {
      const custody = await sql<{
        sufficient: boolean;
      }>`SELECT remaining>=${locked.quantity_base}::numeric(19,4) AS sufficient
        FROM (${transferTransitQuery(locked.company_id, locked.stock_transfer_id)}) transit WHERE sku_id=${locked.sku_id}`.execute(
        context.transaction,
      );
      if (!custody.rows[0]?.sufficient)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Shortage exceeds transfer-attributed in-transit stock',
        );
    }
    if (
      locked.category === 'SHORT_RECEIPT' ||
      locked.category === 'OVER_RECEIPT' ||
      locked.category === 'WRONG_ITEM'
    ) {
      const locationType = locked.category === 'SHORT_RECEIPT' ? 'IN_TRANSIT' : 'QUARANTINE';
      const location = await sql<{
        id: string;
      }>`SELECT id FROM stock_locations WHERE company_id=${locked.company_id} AND location_type=${locationType} AND active=true AND deleted_at IS NULL ORDER BY id`.execute(
        context.transaction,
      );
      if (location.rows.length !== 1)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          `Exactly one active ${locationType} location is required`,
        );
      const base = await sql<{
        id: string;
      }>`SELECT unit.id FROM product_skus sku JOIN sku_units unit ON unit.company_id=sku.company_id AND unit.sku_id=sku.id AND unit.unit_id=sku.base_unit_id AND unit.conversion_to_base=1 AND unit.active=true AND unit.deleted_at IS NULL AND unit.effective_from<=now() AND (unit.effective_to IS NULL OR unit.effective_to>now()) WHERE sku.company_id=${locked.company_id} AND sku.id=${locked.sku_id}`.execute(
        context.transaction,
      );
      if (!base.rows[0])
        throw new AppError(409, 'STATE_CONFLICT', 'Effective base SKU unit is unavailable');
      const command: InventoryPostingCommand = {
        posting_type: 'TRANSFER_DISCREPANCY',
        movement_type: locked.category === 'SHORT_RECEIPT' ? 'TRANSFER_OUT' : 'TRANSFER_IN',
        stock_location_id: location.rows[0]!.id,
        sku_id: locked.sku_id,
        sku_unit_id: base.rows[0].id,
        quantity: locked.quantity_base,
        occurred_at: new Date().toISOString(),
        reference_type: 'TRANSFER_DISCREPANCY',
        reference_id: locked.id,
        reference_line_id: locked.stock_transfer_item_id,
        reason_code_id: locked.reason_code_id,
        correlation_id: locked.correlation_id,
      };
      commands.push(command);
    }
    await lockTransferPostingOrganizations(
      context.transaction,
      context.actor.companyId,
      locked,
      commands,
    );
    const currentContext = { ...context, subject: { ...context.subject, data: locked } };
    if (
      !(await this.access.hasPermission(
        context.actor,
        'approval.action.create',
        context.transaction,
      ))
    )
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    if (!(await this.authorizeSubjectRead(currentContext)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Transfer warehouses are outside current scope');
    if (commands.length > 0) {
      const posted = await this.posting.postBatchWithinTransaction(
        context.transaction,
        context.actor,
        `transfer-discrepancy:${locked.id}`,
        commands,
      );
      postingId = posted.posting_id;
    }
    await sql`INSERT INTO transfer_discrepancy_resolutions(id,company_id,transfer_discrepancy_id,approval_request_id,resolution_code,quantity_base,inventory_posting_id,resolved_at,resolved_by) VALUES(${randomUUID()},${locked.company_id},${locked.id},${locked.approval_request_id},${p.resolution_code},${locked.quantity_base}::numeric,${postingId},now(),${context.actor.userId})`.execute(
      context.transaction,
    );
    await sql`UPDATE transfer_discrepancies SET status='RESOLVED',resolved_at=now(),resolved_by=${context.actor.userId},version_no=version_no+1 WHERE company_id=${locked.company_id} AND id=${locked.id}`.execute(
      context.transaction,
    );
    const result = {
      discrepancy_id: locked.id,
      transfer_id: locked.stock_transfer_id,
      status: 'RESOLVED',
      inventory_posting_id: postingId,
      version_no: locked.version_no + 1,
    };
    return {
      subject: {
        companyId: locked.company_id,
        versionNo: locked.version_no + 1,
        scope: context.subject.scope,
        data: { ...locked, status: 'RESOLVED', version_no: locked.version_no + 1 },
      },
      safeResult: result,
      audit: {
        action: 'inventory.transfer.discrepancy.resolved',
        before: { status: locked.status, version_no: locked.version_no },
        after: result,
      },
      event: {
        aggregateType: 'transfer_discrepancy',
        aggregateId: locked.id,
        eventType: 'transfer.discrepancy.resolved',
        payload: result,
      },
    };
  }
  private async row(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
    lock = false,
  ): Promise<Row | null> {
    const result =
      await sql<Row>`SELECT discrepancy.id,discrepancy.company_id,discrepancy.stock_transfer_id,discrepancy.stock_transfer_item_id,discrepancy.category,discrepancy.quantity_base::text,discrepancy.reason_code_id,discrepancy.notes,discrepancy.status,discrepancy.approval_request_id,discrepancy.version_no,item.sku_id,transfer.source_branch_id,transfer.source_warehouse_id,transfer.destination_branch_id,transfer.destination_warehouse_id,transfer.correlation_id FROM transfer_discrepancies discrepancy JOIN stock_transfer_items item ON item.company_id=discrepancy.company_id AND item.id=discrepancy.stock_transfer_item_id JOIN stock_transfers transfer ON transfer.company_id=discrepancy.company_id AND transfer.id=discrepancy.stock_transfer_id WHERE discrepancy.company_id=${companyId} AND discrepancy.id=${id} ${lock ? sql`FOR UPDATE OF discrepancy` : sql``}`.execute(
        trx,
      );
    return result.rows[0] ?? null;
  }
}
