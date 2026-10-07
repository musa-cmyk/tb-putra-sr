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

export const STOCK_ADJUSTMENT_SUBJECT_TYPE = 'inventory.stock_adjustment';
export const STOCK_ADJUSTMENT_ACTION = 'inventory.adjustment.post';
export const STOCK_ADJUSTMENT_PAYLOAD_SCHEMA_VERSION = 1;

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
  adjustment_id: string;
  document_no: string;
  warehouse_id: string;
  reason_code_id: string;
  lines: Array<{
    line_id: string;
    sku_id: string;
    stock_location_id: string;
    qty_delta_base: string;
  }>;
}

function proposal(value: JsonValue): Proposal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', 'Adjustment approval payload is invalid');
  }
  const row = value as Record<string, JsonValue>;
  if (
    typeof row.adjustment_id !== 'string' ||
    typeof row.document_no !== 'string' ||
    typeof row.warehouse_id !== 'string' ||
    typeof row.reason_code_id !== 'string' ||
    !Array.isArray(row.lines)
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Adjustment approval payload is invalid');
  }
  return row as unknown as Proposal;
}

@Injectable()
export class StockAdjustmentApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = STOCK_ADJUSTMENT_SUBJECT_TYPE;
  readonly module = 'inventory';
  readonly supportedActionCodes = [STOCK_ADJUSTMENT_ACTION] as const;
  readonly requiresSubjectVersion = true;

  constructor(private readonly registry: ApprovalSubjectAdapterRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  makerPermission(): string {
    return 'inventory.adjustment.create';
  }

  supportsPayloadSchemaVersion(_actionCode: string, schemaVersion: number): boolean {
    return schemaVersion === STOCK_ADJUSTMENT_PAYLOAD_SCHEMA_VERSION;
  }

  async readSubject(
    transaction: Transaction<DatabaseSchema>,
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ): Promise<ApprovalSubjectState | null> {
    const result = await sql<SubjectRow>`SELECT adjustment.id,adjustment.company_id,
      adjustment.branch_id,adjustment.warehouse_id,adjustment.document_no,
      adjustment.reason_code_id,adjustment.status,adjustment.version_no,
      request.status AS approval_status
      FROM stock_adjustments adjustment
      LEFT JOIN approval_requests request ON request.company_id=adjustment.company_id
        AND request.id=adjustment.approval_request_id
      WHERE adjustment.company_id=${input.actor.companyId} AND adjustment.id=${input.subjectId}`.execute(
      transaction,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      companyId: row.company_id,
      // Approval snapshots the editable content version. Submission advances the
      // workflow version without changing that content snapshot.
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
    const row = context.subject.data as SubjectRow;
    return Promise.resolve(row.company_id === context.actor.companyId);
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
      throw new AppError(409, 'STATE_CONFLICT', 'Adjustment approval schema is unsupported');
    }
    const row = context.subject.data as SubjectRow;
    const payload = proposal(value);
    if (
      !(
        row.status === 'DRAFT' ||
        (row.status === 'PENDING_APPROVAL' &&
          (row.approval_status === 'PENDING' ||
            row.approval_status === 'IN_REVIEW' ||
            row.approval_status === 'REJECTED' ||
            row.approval_status === 'RETURNED'))
      ) ||
      payload.adjustment_id !== row.id ||
      payload.document_no !== row.document_no ||
      payload.warehouse_id !== row.warehouse_id ||
      payload.reason_code_id !== row.reason_code_id ||
      payload.lines.length === 0
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Adjustment approval proposal is stale');
    }
    const current = await sql<{
      id: string;
      sku_id: string;
      stock_location_id: string;
      qty_delta_base: string;
    }>`SELECT id,sku_id,stock_location_id,qty_delta_base::text FROM stock_adjustment_items
      WHERE company_id=${context.actor.companyId} AND stock_adjustment_id=${row.id}
      ORDER BY line_no`.execute(context.transaction);
    const payloadById = new Map(payload.lines.map((line) => [line.line_id, line]));
    const contentMatches =
      current.rows.length === payload.lines.length &&
      current.rows.every((line) => {
        const snapshot = payloadById.get(line.id);
        return (
          snapshot?.sku_id === line.sku_id &&
          snapshot.stock_location_id === line.stock_location_id &&
          this.sameDecimal(snapshot.qty_delta_base, line.qty_delta_base)
        );
      });
    if (!contentMatches) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Adjustment lines changed after proposal creation',
      );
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
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) {
      throw new Error('invalid stock adjustment approval condition');
    }
    // Unknown condition schemas must not silently authorize a proposal.
    return Promise.resolve(Object.keys(condition).length === 0);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const row = context.subject.data as SubjectRow;
    return Promise.resolve({
      adjustment_id: row.id,
      document_no: row.document_no,
      warehouse_id: row.warehouse_id,
      status: row.status,
    });
  }

  renderSafeProposedChange(_context: ApprovalAdapterContext, value: JsonValue): Promise<JsonValue> {
    const payload = proposal(value);
    return Promise.resolve({
      warehouse_id: payload.warehouse_id,
      reason_code_id: payload.reason_code_id,
      line_count: payload.lines.length,
      lines: payload.lines,
    });
  }

  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${`stock-adjustment:${context.actor.companyId}:${context.subjectId}`},0
    ))`.execute(context.transaction);
  }

  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    value: JsonValue,
    schemaVersion: number,
  ): Promise<ApprovalSubjectActivationResult> {
    const locked = await sql<SubjectRow>`SELECT adjustment.id,adjustment.company_id,
      adjustment.branch_id,adjustment.warehouse_id,adjustment.document_no,
      adjustment.reason_code_id,adjustment.status,adjustment.version_no,
      request.status AS approval_status
      FROM stock_adjustments adjustment
      LEFT JOIN approval_requests request ON request.company_id=adjustment.company_id
        AND request.id=adjustment.approval_request_id
      WHERE adjustment.company_id=${context.actor.companyId} AND adjustment.id=${context.subjectId}
      FOR UPDATE OF adjustment`.execute(context.transaction);
    const before = locked.rows[0];
    if (!before || before.status !== 'PENDING_APPROVAL') {
      throw new AppError(409, 'STATE_CONFLICT', 'Adjustment is no longer pending approval');
    }
    const validationContext: ApprovalAdapterContext = {
      ...context,
      subject: {
        ...context.subject,
        versionNo: before.version_no,
        data: { ...before, status: 'DRAFT' },
      },
    };
    await this.validateProposal(validationContext, value, schemaVersion);
    const updated = await sql<SubjectRow>`UPDATE stock_adjustments SET status='APPROVED',
      version_no=version_no+1,updated_at=now(),updated_by=${context.actor.userId}
      WHERE company_id=${context.actor.companyId} AND id=${context.subjectId}
      RETURNING id,company_id,branch_id,warehouse_id,document_no,reason_code_id,status,version_no`.execute(
      context.transaction,
    );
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
        adjustment_id: after.id,
        document_no: after.document_no,
        status: after.status,
        version_no: after.version_no,
      },
      audit: {
        action: 'inventory.adjustment.approved',
        before: { status: before.status, version_no: before.version_no },
        after: { status: after.status, version_no: after.version_no },
      },
      event: {
        aggregateType: 'stock_adjustment',
        aggregateId: after.id,
        eventType: 'inventory.adjustment.approved',
        payload: {
          adjustment_id: after.id,
          document_no: after.document_no,
          status: after.status,
          version_no: after.version_no,
        },
      },
    };
  }
}
