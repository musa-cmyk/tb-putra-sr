import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';

export const STOCK_OPNAME_SUBJECT_TYPE = 'inventory.stock_opname';
export const STOCK_OPNAME_ACTION = 'inventory.opname.post';
export const STOCK_OPNAME_PAYLOAD_SCHEMA_VERSION = 1;

interface SubjectRow {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  status: string;
  version_no: number;
  approval_status: string | null;
}

interface Proposal {
  opname_id: string;
  document_no: string;
  warehouse_id: string;
  reason_code_id: string;
  snapshot_at: string;
  lines: Array<{
    line_id: string;
    sku_id: string;
    stock_location_id: string;
    system_qty_base: string;
    system_balance_version: number;
    counted_qty_base: string;
    variance_qty_base: string;
  }>;
}

function parseProposal(value: JsonValue): Proposal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', 'Stock opname approval payload is invalid');
  }
  const row = value as Record<string, JsonValue>;
  if (
    typeof row.opname_id !== 'string' ||
    typeof row.document_no !== 'string' ||
    typeof row.warehouse_id !== 'string' ||
    typeof row.reason_code_id !== 'string' ||
    typeof row.snapshot_at !== 'string' ||
    !Array.isArray(row.lines)
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Stock opname approval payload is invalid');
  }
  return row as unknown as Proposal;
}

@Injectable()
export class StockOpnameApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = STOCK_OPNAME_SUBJECT_TYPE;
  readonly module = 'inventory';
  readonly supportedActionCodes = [STOCK_OPNAME_ACTION] as const;
  readonly requiresSubjectVersion = true;

  constructor(private readonly registry: ApprovalSubjectAdapterRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  makerPermission(): string {
    return 'inventory.opname.review';
  }

  supportsPayloadSchemaVersion(_actionCode: string, schemaVersion: number): boolean {
    return schemaVersion === STOCK_OPNAME_PAYLOAD_SCHEMA_VERSION;
  }

  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    const result = await sql<SubjectRow>`SELECT opname.id,opname.company_id,opname.branch_id,
      opname.warehouse_id,opname.document_no,opname.reason_code_id,opname.status,
      opname.version_no,request.status AS approval_status
      FROM stock_opnames opname
      LEFT JOIN approval_requests request ON request.company_id=opname.company_id
        AND request.id=opname.approval_request_id
      WHERE opname.company_id=${input.actor.companyId} AND opname.id=${input.subjectId}`.execute(
      transaction,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      versionNo:
        row.status === 'PENDING_APPROVAL' &&
        (row.approval_status === 'PENDING' || row.approval_status === 'IN_REVIEW')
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

  authorizeSubjectRead(context: ApprovalAdapterContext): Promise<boolean> {
    return Promise.resolve(
      (context.subject.data as SubjectRow).company_id === context.actor.companyId,
    );
  }

  canonicalizeProposal(_context: ApprovalAdapterContext, value: unknown): Promise<JsonValue> {
    return Promise.resolve(value as JsonValue);
  }

  async validateProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    schemaVersion: number,
  ): Promise<void> {
    if (!this.supportsPayloadSchemaVersion(context.actionCode, schemaVersion)) {
      throw new AppError(409, 'STATE_CONFLICT', 'Stock opname approval schema is unsupported');
    }
    const row = context.subject.data as SubjectRow;
    const payload = parseProposal(value);
    const editable =
      row.status === 'DRAFT' ||
      row.status === 'COUNTING' ||
      row.status === 'REVIEW' ||
      (row.status === 'PENDING_APPROVAL' &&
        (row.approval_status === 'PENDING' ||
          row.approval_status === 'IN_REVIEW' ||
          row.approval_status === 'REJECTED' ||
          row.approval_status === 'RETURNED'));
    if (
      !editable ||
      payload.opname_id !== row.id ||
      payload.document_no !== row.document_no ||
      payload.warehouse_id !== row.warehouse_id ||
      payload.reason_code_id !== row.reason_code_id ||
      payload.lines.length === 0
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Stock opname approval proposal is stale');
    }
    const current = await sql<{
      id: string;
      sku_id: string;
      stock_location_id: string;
      system_qty_base: string;
      system_balance_version: number;
      counted_qty_base: string | null;
      variance_qty_base: string | null;
    }>`SELECT id,sku_id,stock_location_id,system_qty_base::text,system_balance_version,
      counted_qty_base::text,variance_qty_base::text FROM stock_opname_items
      WHERE company_id=${context.actor.companyId} AND stock_opname_id=${row.id}
      ORDER BY line_no`.execute(context.transaction);
    const snapshots = new Map(payload.lines.map((line) => [line.line_id, line]));
    const matches =
      current.rows.length === payload.lines.length &&
      current.rows.every((line) => {
        const snapshot = snapshots.get(line.id);
        return (
          snapshot?.sku_id === line.sku_id &&
          snapshot.stock_location_id === line.stock_location_id &&
          snapshot.system_balance_version === line.system_balance_version &&
          this.sameDecimal(snapshot.system_qty_base, line.system_qty_base) &&
          line.counted_qty_base !== null &&
          line.variance_qty_base !== null &&
          this.sameDecimal(snapshot.counted_qty_base, line.counted_qty_base) &&
          this.sameDecimal(snapshot.variance_qty_base, line.variance_qty_base)
        );
      });
    if (!matches) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Stock opname counts changed after review');
    }
  }

  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    value: JsonValue,
    condition: JsonValue,
  ): Promise<boolean> {
    parseProposal(value);
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) {
      throw new Error('invalid stock opname approval condition');
    }
    return Promise.resolve(Object.keys(condition).length === 0);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as SubjectRow;
    return Promise.resolve({
      opname_id: row.id,
      document_no: row.document_no,
      warehouse_id: row.warehouse_id,
      status: row.status,
    });
  }

  renderSafeProposedChange(_context: ApprovalAdapterContext, value: JsonValue): Promise<JsonValue> {
    const payload = parseProposal(value);
    return Promise.resolve({
      warehouse_id: payload.warehouse_id,
      snapshot_at: payload.snapshot_at,
      line_count: payload.lines.length,
      lines: payload.lines,
    });
  }

  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${`stock-opname:${context.actor.companyId}:${context.subjectId}`},0
    ))`.execute(context.transaction);
  }

  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    schemaVersion: number,
  ): Promise<ApprovalSubjectActivationResult> {
    const locked = await sql<SubjectRow>`SELECT opname.id,opname.company_id,opname.branch_id,
      opname.warehouse_id,opname.document_no,opname.reason_code_id,opname.status,
      opname.version_no,request.status AS approval_status
      FROM stock_opnames opname
      LEFT JOIN approval_requests request ON request.company_id=opname.company_id
        AND request.id=opname.approval_request_id
      WHERE opname.company_id=${context.actor.companyId} AND opname.id=${context.subjectId}
      FOR UPDATE OF opname`.execute(context.transaction);
    const before = locked.rows[0];
    if (!before || before.status !== 'PENDING_APPROVAL') {
      throw new AppError(409, 'STATE_CONFLICT', 'Stock opname is no longer pending approval');
    }
    await this.validateProposal(
      {
        ...context,
        subject: {
          ...context.subject,
          versionNo: before.version_no,
          data: { ...before, status: 'REVIEW' },
        },
      },
      value,
      schemaVersion,
    );
    const updated = await sql<SubjectRow>`UPDATE stock_opnames SET status='APPROVED',
      approved_at=now(),approved_by=${context.actor.userId},version_no=version_no+1,
      updated_at=now(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}
      RETURNING id,company_id,branch_id,warehouse_id,document_no,reason_code_id,status,
        version_no,NULL::varchar AS approval_status`.execute(context.transaction);
    const after = updated.rows[0]!;
    return {
      subject: {
        companyId: after.company_id,
        versionNo: after.version_no,
        scope: {
          scopeType: 'WAREHOUSE',
          scopeId: after.warehouse_id,
          branchId: after.branch_id,
          warehouseId: after.warehouse_id,
        },
        data: after,
      },
      safeResult: {
        opname_id: after.id,
        document_no: after.document_no,
        status: after.status,
        version_no: after.version_no,
      },
      audit: {
        action: 'inventory.opname.approved',
        before: { status: before.status, version_no: before.version_no },
        after: { status: after.status, version_no: after.version_no },
      },
      event: {
        aggregateType: 'stock_opname',
        aggregateId: after.id,
        eventType: 'inventory.opname.approved',
        payload: {
          opname_id: after.id,
          document_no: after.document_no,
          status: after.status,
          version_no: after.version_no,
        },
      },
    };
  }

  private sameDecimal(left: string, right: string): boolean {
    const normalize = (input: string) => input.replace(/(?:\.0+|(?:(\.\d*?)0+))$/u, '$1');
    return normalize(left) === normalize(right);
  }
}
