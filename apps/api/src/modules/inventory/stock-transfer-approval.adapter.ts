import { randomUUID } from 'node:crypto';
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

export const STOCK_TRANSFER_SUBJECT_TYPE = 'inventory.stock_transfer';
export const STOCK_TRANSFER_ACTION = 'inventory.transfer.approve';
export const STOCK_TRANSFER_PAYLOAD_SCHEMA_VERSION = 1;

interface TransferSubjectRow {
  id: string;
  company_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
  document_no: string;
  status: string;
  version_no: number;
  approval_status: string | null;
}
interface ProposalLine {
  line_id: string;
  sku_id: string;
  sku_unit_id: string;
  source_stock_location_id: string;
  destination_stock_location_id: string;
  requested_qty_base: string;
}
interface Proposal {
  transfer_id: string;
  document_no: string;
  source_warehouse_id: string;
  destination_warehouse_id: string;
  lines: ProposalLine[];
}

function proposal(value: JsonValue): Proposal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', 'Transfer approval payload is invalid');
  }
  const row = value as Record<string, JsonValue>;
  if (
    typeof row.transfer_id !== 'string' ||
    typeof row.document_no !== 'string' ||
    typeof row.source_warehouse_id !== 'string' ||
    typeof row.destination_warehouse_id !== 'string' ||
    !Array.isArray(row.lines) ||
    row.lines.length === 0
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Transfer approval payload is invalid');
  }
  return row as unknown as Proposal;
}

@Injectable()
export class StockTransferApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = STOCK_TRANSFER_SUBJECT_TYPE;
  readonly module = 'inventory';
  readonly supportedActionCodes = [STOCK_TRANSFER_ACTION] as const;
  readonly requiresSubjectVersion = true;

  constructor(
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }
  makerPermission(): string {
    return 'transfer.request';
  }
  supportsPayloadSchemaVersion(_action: string, version: number): boolean {
    return version === STOCK_TRANSFER_PAYLOAD_SCHEMA_VERSION;
  }

  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    const result = await sql<TransferSubjectRow>`SELECT transfer.id,transfer.company_id,
      transfer.source_branch_id,transfer.source_warehouse_id,transfer.destination_branch_id,
      transfer.destination_warehouse_id,transfer.document_no,transfer.status,transfer.version_no,
      request.status AS approval_status FROM stock_transfers transfer
      LEFT JOIN approval_requests request ON request.company_id=transfer.company_id
        AND request.id=transfer.approval_request_id
      WHERE transfer.company_id=${input.actor.companyId} AND transfer.id=${input.subjectId}`.execute(
      transaction,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo:
        row.status === 'REQUESTED' && ['PENDING', 'IN_REVIEW'].includes(row.approval_status ?? '')
          ? row.version_no - 1
          : row.version_no,
      scope: {
        scopeType: 'WAREHOUSE',
        scopeId: row.source_warehouse_id,
        branchId: row.source_branch_id,
        warehouseId: row.source_warehouse_id,
      },
      data: row,
    };
  }
  async authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    const row = context.subject.data as TransferSubjectRow;
    const scopes = await this.access.scopes(context.actor, context.transaction);
    return (
      row.company_id === context.actor.companyId &&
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
  canonicalizeProposal(_context: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    return Promise.resolve(value as JsonValue);
  }
  async validateProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<void> {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, version)) {
      throw new AppError(409, 'STATE_CONFLICT', 'Transfer approval schema is unsupported');
    }
    const payload = proposal(value);
    const subject = context.subject.data as TransferSubjectRow;
    if (
      payload.transfer_id !== subject.id ||
      payload.document_no !== subject.document_no ||
      payload.source_warehouse_id !== subject.source_warehouse_id ||
      payload.destination_warehouse_id !== subject.destination_warehouse_id
    ) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Transfer approval proposal is stale');
    }
    const current = await sql<ProposalLine>`SELECT id AS line_id,sku_id,sku_unit_id,
      source_stock_location_id,destination_stock_location_id,requested_qty_base::text
      FROM stock_transfer_items WHERE company_id=${context.actor.companyId}
        AND stock_transfer_id=${subject.id} ORDER BY line_no`.execute(context.transaction);
    const snapshots = new Map(payload.lines.map((line) => [line.line_id, line]));
    const unchanged =
      current.rows.length === payload.lines.length &&
      current.rows.every((line) => {
        const snapshot = snapshots.get(line.line_id);
        return (
          snapshot?.sku_id === line.sku_id &&
          snapshot.sku_unit_id === line.sku_unit_id &&
          snapshot.source_stock_location_id === line.source_stock_location_id &&
          snapshot.destination_stock_location_id === line.destination_stock_location_id &&
          this.sameDecimal(snapshot.requested_qty_base, line.requested_qty_base)
        );
      });
    if (!unchanged) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Transfer lines changed after request');
    }
  }

  private sameDecimal(left: string, right: string): boolean {
    const normalize = (value: string) => value.replace(/(?:\.0+|(?:(\.\d*?)0+))$/u, '$1');
    return normalize(left) === normalize(right);
  }

  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    value: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    proposal(value);
    if (!condition || typeof condition !== 'object' || Array.isArray(condition))
      throw new Error('invalid transfer policy condition');
    return Promise.resolve(Object.keys(condition).length === 0);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as TransferSubjectRow;
    return Promise.resolve({
      transfer_id: row.id,
      document_no: row.document_no,
      status: row.status,
      source_warehouse_id: row.source_warehouse_id,
      destination_warehouse_id: row.destination_warehouse_id,
    });
  }
  renderSafeProposedChange(_context: ApprovalAdapterContext, value: JsonValue): Promise<JsonValue> {
    const payload = proposal(value);
    return Promise.resolve({
      source_warehouse_id: payload.source_warehouse_id,
      destination_warehouse_id: payload.destination_warehouse_id,
      line_count: payload.lines.length,
      lines: payload.lines.map((line) => ({ ...line })),
    });
  }
  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${`stock-transfer:${context.actor.companyId}:${context.subjectId}`},0))`.execute(
      context.transaction,
    );
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    const locked = await sql<TransferSubjectRow>`SELECT transfer.id,transfer.company_id,
      transfer.source_branch_id,transfer.source_warehouse_id,transfer.destination_branch_id,
      transfer.destination_warehouse_id,transfer.document_no,transfer.status,transfer.version_no,
      request.status AS approval_status FROM stock_transfers transfer
      LEFT JOIN approval_requests request ON request.company_id=transfer.company_id
        AND request.id=transfer.approval_request_id
      WHERE transfer.company_id=${context.actor.companyId} AND transfer.id=${context.subjectId}
      FOR UPDATE OF transfer`.execute(context.transaction);
    const before = locked.rows[0];
    if (!before || before.status !== 'REQUESTED')
      throw new AppError(409, 'STATE_CONFLICT', 'Transfer is no longer awaiting approval');
    await this.validateProposal(
      { ...context, subject: { ...context.subject, data: before } },
      value,
      version,
    );
    const lines = proposal(value).lines;
    const keys = [
      ...new Set(
        lines.map(
          (line) =>
            `inventory-balance:${context.actor.companyId}:${line.source_stock_location_id}:${line.sku_id}`,
        ),
      ),
    ].sort();
    for (const key of keys)
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(
        context.transaction,
      );
    // Same balance -> ordered warehouse barrier protocol as inventory posting.
    // Organization deactivation takes these barriers before locking master rows.
    const warehouseIds = [
      ...new Set([before.source_warehouse_id, before.destination_warehouse_id]),
    ].sort();
    for (const warehouseId of warehouseIds)
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-warehouse:${context.actor.companyId}:${warehouseId}`},0))`.execute(
        context.transaction,
      );
    const currentContext = { ...context, subject: { ...context.subject, data: before } };
    await this.validateProposal(currentContext, value, version);
    if (!(await this.authorizeSubjectRead(currentContext)))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Transfer warehouses are outside current scope');
    const parents = await sql<{ id: string }>`SELECT warehouse.id FROM warehouses warehouse
      JOIN branches branch ON branch.company_id=warehouse.company_id AND branch.id=warehouse.branch_id
      WHERE warehouse.company_id=${context.actor.companyId}
        AND ((warehouse.id=${before.source_warehouse_id} AND warehouse.branch_id=${before.source_branch_id})
          OR (warehouse.id=${before.destination_warehouse_id} AND warehouse.branch_id=${before.destination_branch_id}))
        AND warehouse.active=true AND warehouse.deleted_at IS NULL AND branch.active=true AND branch.deleted_at IS NULL
      ORDER BY warehouse.id FOR SHARE OF warehouse,branch`.execute(context.transaction);
    if (parents.rows.length !== warehouseIds.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Active transfer warehouse references are unavailable',
      );
    const locations = await sql<{
      line_id: string;
    }>`SELECT item.id AS line_id FROM stock_transfer_items item
      JOIN stock_locations source ON source.company_id=item.company_id AND source.id=item.source_stock_location_id
      JOIN stock_locations destination ON destination.company_id=item.company_id AND destination.id=item.destination_stock_location_id
      WHERE item.company_id=${context.actor.companyId} AND item.stock_transfer_id=${before.id}
        AND source.branch_id=${before.source_branch_id} AND source.warehouse_id=${before.source_warehouse_id}
        AND destination.branch_id=${before.destination_branch_id} AND destination.warehouse_id=${before.destination_warehouse_id}
        AND source.location_type='WAREHOUSE' AND destination.location_type='WAREHOUSE'
        AND source.active=true AND source.deleted_at IS NULL AND destination.active=true AND destination.deleted_at IS NULL
      ORDER BY item.line_no FOR SHARE OF source,destination`.execute(context.transaction);
    if (locations.rows.length !== lines.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Active transfer location references are unavailable',
      );
    for (const line of lines) {
      const balance = await sql<{
        available_qty: string;
        sufficient: boolean;
      }>`SELECT available_qty::text,
        available_qty>=${line.requested_qty_base}::numeric(19,4) AS sufficient FROM stock_balances
        WHERE company_id=${context.actor.companyId} AND sku_id=${line.sku_id}
          AND stock_location_id=${line.source_stock_location_id} FOR UPDATE`.execute(
        context.transaction,
      );
      const row = balance.rows[0];
      if (!row?.sufficient) {
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Insufficient available stock for transfer reservation',
        );
      }
      await sql`INSERT INTO stock_reservations(id,company_id,stock_transfer_id,stock_transfer_item_id,
        sku_id,stock_location_id,quantity_reserved_base,created_by)
        VALUES(${randomUUID()},${context.actor.companyId},${before.id},${line.line_id},${line.sku_id},
          ${line.source_stock_location_id},${line.requested_qty_base}::numeric(19,4),${context.actor.userId})`.execute(
        context.transaction,
      );
      await sql`UPDATE stock_balances SET reserved_qty=reserved_qty+${line.requested_qty_base}::numeric(19,4),
        version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
        WHERE company_id=${context.actor.companyId} AND sku_id=${line.sku_id}
          AND stock_location_id=${line.source_stock_location_id}`.execute(context.transaction);
    }
    const updated = await sql<TransferSubjectRow>`UPDATE stock_transfers SET status='APPROVED',
      approved_at=now(),approved_by=${context.actor.userId},version_no=version_no+1,
      updated_at=now(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${before.id}
      RETURNING id,company_id,source_branch_id,source_warehouse_id,destination_branch_id,
        destination_warehouse_id,document_no,status,version_no,NULL::varchar AS approval_status`.execute(
      context.transaction,
    );
    const after = updated.rows[0]!;
    const result = {
      transfer_id: after.id,
      document_no: after.document_no,
      status: after.status,
      reservation_count: lines.length,
      version_no: after.version_no,
    };
    return {
      subject: {
        companyId: after.company_id,
        versionNo: after.version_no,
        scope: {
          scopeType: 'WAREHOUSE',
          scopeId: after.source_warehouse_id,
          branchId: after.source_branch_id,
          warehouseId: after.source_warehouse_id,
        },
        data: after,
      },
      safeResult: result,
      audit: {
        action: 'inventory.transfer.approved',
        before: { status: before.status, version_no: before.version_no },
        after: result,
      },
      event: {
        aggregateType: 'stock_transfer',
        aggregateId: after.id,
        eventType: 'transfer.approved',
        payload: result,
      },
    };
  }
}
