import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalRequestStatus,
  Database,
  DatabaseSchema,
  JsonValue,
  StockAdjustmentStatus,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import {
  InventoryPostingService,
  type InventoryPostingCommand,
} from './inventory-posting.service.js';
import {
  STOCK_ADJUSTMENT_ACTION,
  STOCK_ADJUSTMENT_PAYLOAD_SCHEMA_VERSION,
  STOCK_ADJUSTMENT_SUBJECT_TYPE,
} from './stock-adjustment-approval.adapter.js';

interface DecimalParts {
  coefficient: bigint;
  scale: number;
}

export interface StockAdjustmentLineInput {
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  quantity_delta: string;
  reason_code_id?: string | null | undefined;
  note?: string | null | undefined;
}

export interface StockAdjustmentCreateInput {
  warehouse_id: string;
  adjustment_type: string;
  reason_code_id: string;
  notes?: string | null | undefined;
  lines: StockAdjustmentLineInput[];
}

export interface StockAdjustmentUpdateInput {
  reason_code_id?: string | undefined;
  notes?: string | null | undefined;
  lines?: StockAdjustmentLineInput[] | undefined;
}

export interface StockAdjustmentPageInput {
  pageSize: number;
  cursor?: string | undefined;
  status?: StockAdjustmentStatus | undefined;
  warehouseId?: string | undefined;
}

interface AdjustmentRow {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  adjustment_type: string;
  reason_code_id: string;
  approval_request_id: string | null;
  inventory_posting_id: string | null;
  notes: string | null;
  status: StockAdjustmentStatus;
  correlation_id: string;
  submitted_at: Date | null;
  submitted_by: string | null;
  posted_at: Date | null;
  posted_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  version_no: number;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string | null;
}

interface AdjustmentLineRow {
  id: string;
  stock_adjustment_id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  quantity_delta: string;
  qty_delta_base: string;
  reason_code_id: string | null;
  note: string | null;
  inventory_posting_id: string | null;
  inventory_ledger_id: string | null;
}

interface ConversionRow {
  branch_id: string;
  warehouse_id: string;
  conversion_to_base: string;
  decimal_scale: number;
}

export interface StockAdjustmentResult extends Record<string, JsonValue> {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  adjustment_type: string;
  reason_code_id: string;
  approval_request_id: string | null;
  approval_status: ApprovalRequestStatus | null;
  effective_workflow_label: StockAdjustmentStatus | 'REJECTED' | 'RETURNED' | 'EXPIRED';
  inventory_posting_id: string | null;
  notes: string | null;
  status: StockAdjustmentStatus;
  correlation_id: string;
  submitted_at: string | null;
  submitted_by: string | null;
  posted_at: string | null;
  posted_by: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  version_no: number;
  created_at: string;
  created_by: string;
  updated_at: string;
  updated_by: string | null;
  lines: Array<Record<string, JsonValue>>;
}

@Injectable()
export class StockAdjustmentService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly approvals: ApprovalRequestService,
    private readonly inventoryPosting: InventoryPostingService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async list(
    actor: ActorContext,
    page: StockAdjustmentPageInput,
  ): Promise<{ items: StockAdjustmentResult[]; next: string | null }> {
    await this.assertPermission(actor, 'inventory.adjustment.read');
    const cursor = page.cursor ? this.decodeCursor(page.cursor) : null;
    const result = await sql<AdjustmentRow>`WITH effective_scopes AS MATERIALIZED (
        SELECT scope.scope_type,scope.scope_id,scope.effect
        FROM user_scopes scope
        WHERE scope.company_id=${actor.companyId} AND scope.user_id=${actor.userId}
        UNION ALL
        SELECT scope.scope_type,scope.scope_id,scope.effect
        FROM user_scopes scope
        JOIN user_roles assignment ON assignment.company_id=scope.company_id
          AND assignment.role_id=scope.role_id
        JOIN roles role ON role.company_id=assignment.company_id AND role.id=assignment.role_id
          AND role.active=true AND role.deleted_at IS NULL
        WHERE scope.company_id=${actor.companyId} AND assignment.user_id=${actor.userId}
          AND assignment.effective_from<=now()
          AND (assignment.effective_to IS NULL OR assignment.effective_to>now())
      )
      SELECT adjustment.* FROM stock_adjustments adjustment
      WHERE adjustment.company_id=${actor.companyId}
        AND EXISTS (
          SELECT 1 FROM effective_scopes scope WHERE scope.effect='ALLOW' AND (
            (scope.scope_type='COMPANY' AND scope.scope_id=adjustment.company_id)
            OR (scope.scope_type='BRANCH' AND scope.scope_id=adjustment.branch_id)
            OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=adjustment.warehouse_id)
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM effective_scopes scope WHERE scope.effect='DENY' AND (
            (scope.scope_type='COMPANY' AND scope.scope_id=adjustment.company_id)
            OR (scope.scope_type='BRANCH' AND scope.scope_id=adjustment.branch_id)
            OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=adjustment.warehouse_id)
          )
        )
        ${page.status ? sql`AND adjustment.status=${page.status}` : sql``}
        ${page.warehouseId ? sql`AND adjustment.warehouse_id=${page.warehouseId}` : sql``}
        ${cursor ? sql`AND (adjustment.created_at,adjustment.id)<(${cursor.createdAt},${cursor.id}::uuid)` : sql``}
      ORDER BY adjustment.created_at DESC,adjustment.id DESC
      LIMIT ${page.pageSize + 1}`.execute(this.db);
    const pageRows = result.rows.slice(0, page.pageSize);
    const items = await Promise.all(pageRows.map((row) => this.hydrate(row)));
    const last = pageRows.at(-1);
    return {
      items,
      next:
        result.rows.length > page.pageSize && last
          ? this.encodeCursor({ createdAt: last.created_at.toISOString(), id: last.id })
          : null,
    };
  }

  async detail(actor: ActorContext, id: string): Promise<StockAdjustmentResult> {
    await this.assertPermission(actor, 'inventory.adjustment.read');
    const row = await this.read(actor.companyId, id);
    await this.assertScope(actor, row.branch_id, row.warehouse_id);
    return this.hydrate(row);
  }

  async create(
    actor: ActorContext,
    key: string,
    input: StockAdjustmentCreateInput,
  ): Promise<StockAdjustmentResult> {
    const canonical = this.canonicalCreate(input);
    return this.db
      .transaction()
      .execute(async (transaction) => {
        const authorized = await this.assertAuthorized(
          transaction,
          actor,
          'inventory.adjustment.create',
          canonical.warehouse_id,
        );
        const claim = await this.claim(
          transaction,
          actor,
          key,
          'inventory.adjustment.create',
          canonical,
        );
        if (claim.replay) return claim.responseJson as StockAdjustmentResult;
        // Creation has no balance/ledger locks. Hold the actor FK first, then active
        // parents/locations; do not apply this order to posting paths.
        const identity = await sql<{ id: string }>`SELECT id FROM users
        WHERE company_id=${actor.companyId} AND id=${actor.userId} AND active=true
          AND account_status='ACTIVE' AND deleted_at IS NULL FOR KEY SHARE NOWAIT`.execute(
          transaction,
        );
        if (!identity.rows[0])
          throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Actor is no longer active');
        const warehouse = await this.warehouse(
          transaction,
          actor.companyId,
          canonical.warehouse_id,
          true,
        );
        if (warehouse.branch_id !== authorized.branch_id)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Warehouse organization binding changed',
            false,
          );
        await this.assertAuthorized(
          transaction,
          actor,
          'inventory.adjustment.create',
          canonical.warehouse_id,
          warehouse.branch_id,
        );
        await this.reason(transaction, actor.companyId, canonical.reason_code_id);
        const id = randomUUID();
        const documentNo = `ADJ-${id.replaceAll('-', '').toUpperCase()}`;
        const lines = await this.canonicalLines(
          transaction,
          actor.companyId,
          canonical.warehouse_id,
          canonical.lines,
          true,
        );
        await sql`INSERT INTO stock_adjustments(
        id,company_id,branch_id,warehouse_id,document_no,adjustment_type,reason_code_id,
        notes,correlation_id,created_by,updated_by
      ) VALUES (
        ${id},${actor.companyId},${warehouse.branch_id},${canonical.warehouse_id},${documentNo},
        ${canonical.adjustment_type},${canonical.reason_code_id},${canonical.notes},${actor.requestId},
        ${actor.userId},${actor.userId}
      )`.execute(transaction);
        await this.replaceLines(transaction, actor, id, lines);
        const response = await this.hydrate(
          await this.lock(transaction, actor.companyId, id),
          transaction,
        );
        await this.recordMutation(transaction, actor, claim.id, 201, 'created', null, response);
        return response;
      })
      .catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Adjustment references are busy', false);
        throw error;
      });
  }

  async update(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: StockAdjustmentUpdateInput,
  ): Promise<StockAdjustmentResult> {
    const canonical = this.canonicalUpdate(input);
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.adjustment.create',
        before.warehouse_id,
        before.branch_id,
      );
      await this.assertEditable(transaction, before, expectedVersion);
      const claim = await this.claim(transaction, actor, key, 'inventory.adjustment.update', {
        id,
        expected_version: expectedVersion,
        ...canonical,
      });
      if (claim.replay) return claim.responseJson as StockAdjustmentResult;
      const reasonCodeId = canonical.reason_code_id ?? before.reason_code_id;
      await this.reason(transaction, actor.companyId, reasonCodeId);
      if (canonical.lines) {
        const lines = await this.canonicalLines(
          transaction,
          actor.companyId,
          before.warehouse_id,
          canonical.lines,
        );
        await sql`DELETE FROM stock_adjustment_items
          WHERE company_id=${actor.companyId} AND stock_adjustment_id=${id}`.execute(transaction);
        await this.replaceLines(transaction, actor, id, lines);
      }
      await sql`UPDATE stock_adjustments SET reason_code_id=${reasonCodeId},
        notes=${canonical.notes === undefined ? before.notes : canonical.notes},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}`.execute(transaction);
      const response = await this.hydrate(
        await this.lock(transaction, actor.companyId, id),
        transaction,
      );
      await this.recordMutation(
        transaction,
        actor,
        claim.id,
        200,
        'updated',
        this.serializeHeader(before),
        response,
      );
      return response;
    });
  }

  async submitForApproval(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<StockAdjustmentResult> {
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.adjustment.create',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.adjustment.submit', {
        id,
        expected_version: expectedVersion,
      });
      if (claim.replay) return claim.responseJson as StockAdjustmentResult;
      const predecessor = await this.assertEditable(transaction, before, expectedVersion);
      const lines = await this.lines(transaction, actor.companyId, id);
      if (lines.length === 0) {
        throw AppError.validation('lines', 'MIN_ITEMS', 'At least one adjustment line is required');
      }
      const approval = await this.approvals.createWithinTransaction(transaction, actor, key, {
        subjectType: STOCK_ADJUSTMENT_SUBJECT_TYPE,
        subjectId: id,
        actionCode: STOCK_ADJUSTMENT_ACTION,
        payloadSchemaVersion: STOCK_ADJUSTMENT_PAYLOAD_SCHEMA_VERSION,
        expectedSubjectVersion: expectedVersion,
        proposedPayload: {
          adjustment_id: id,
          document_no: before.document_no,
          warehouse_id: before.warehouse_id,
          reason_code_id: before.reason_code_id,
          lines: lines.map((line) => ({
            line_id: line.id,
            sku_id: line.sku_id,
            stock_location_id: line.stock_location_id,
            qty_delta_base: line.qty_delta_base,
          })),
        },
        supersedesApprovalRequestId: predecessor,
      });
      await sql`UPDATE stock_adjustments SET status='PENDING_APPROVAL',
        approval_request_id=${approval.id},submitted_at=now(),submitted_by=${actor.userId},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}`.execute(transaction);
      const response = await this.hydrate(
        await this.lock(transaction, actor.companyId, id),
        transaction,
      );
      await this.audit.append(transaction, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'inventory.adjustment.submitted',
        entityType: 'stock_adjustment',
        entityId: id,
        requestId: actor.requestId,
        branchId: before.branch_id,
        before: this.serializeHeader(before),
        after: response,
      });
      await this.idempotency.complete(transaction, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'stock_adjustment',
        resourceId: id,
      });
      return response;
    });
  }

  async post(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    postingAt?: string,
  ): Promise<StockAdjustmentResult> {
    const occurredAt = postingAt ? new Date(postingAt) : new Date();
    if (Number.isNaN(occurredAt.getTime())) {
      throw AppError.validation('posting_at', 'INVALID_TIMESTAMP', 'posting_at is invalid');
    }
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.adjustment.post',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.adjustment.post', {
        id,
        expected_version: expectedVersion,
        posting_at: postingAt ?? null,
      });
      if (claim.replay) return claim.responseJson as StockAdjustmentResult;
      this.assertVersion(before, expectedVersion);
      if (before.status !== 'APPROVED' || !before.approval_request_id) {
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Only an approved stock adjustment may be posted',
        );
      }
      const approval = await sql<{ status: string }>`SELECT status FROM approval_requests
        WHERE company_id=${actor.companyId} AND id=${before.approval_request_id}`.execute(
        transaction,
      );
      if (approval.rows[0]?.status !== 'APPROVED') {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval request is not approved');
      }
      const lines = await this.lines(transaction, actor.companyId, id);
      if (lines.length === 0) {
        throw AppError.validation('lines', 'MIN_ITEMS', 'At least one adjustment line is required');
      }
      const postingCommands: InventoryPostingCommand[] = lines.map((line) => {
        const magnitude = line.quantity_delta.startsWith('-')
          ? line.quantity_delta.slice(1)
          : line.quantity_delta;
        return {
          posting_type: 'STOCK_ADJUSTMENT',
          movement_type: line.quantity_delta.startsWith('-') ? 'ADJUSTMENT_OUT' : 'ADJUSTMENT_IN',
          stock_location_id: line.stock_location_id,
          sku_id: line.sku_id,
          sku_unit_id: line.sku_unit_id,
          quantity: magnitude,
          occurred_at: occurredAt.toISOString(),
          reference_type: 'STOCK_ADJUSTMENT',
          reference_id: id,
          reference_line_id: line.id,
          reason_code_id: line.reason_code_id ?? before.reason_code_id,
          correlation_id: before.correlation_id,
        };
      });
      const posting = await this.inventoryPosting.postBatchWithinTransaction(
        transaction,
        actor,
        `adj:${id}`,
        postingCommands,
      );
      for (const [index, line] of lines.entries()) {
        const result = posting.lines[index]!;
        if (result.quantity_base !== line.qty_delta_base) {
          throw new AppError(
            409,
            'VERSION_CONFLICT',
            'Effective UOM conversion changed after adjustment approval',
          );
        }
        await sql`UPDATE stock_adjustment_items SET
          inventory_posting_id=${result.posting_id},inventory_ledger_id=${result.ledger_id},
          updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${line.id}`.execute(transaction);
      }
      await sql`UPDATE stock_adjustments SET status='POSTED',posted_at=now(),posted_by=${actor.userId},
        version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}`.execute(transaction);
      const response = await this.hydrate(
        await this.lock(transaction, actor.companyId, id),
        transaction,
      );
      const evidence = {
        adjustment_id: id,
        document_no: before.document_no,
        status: response.status,
        inventory_posting_id: posting.posting_id,
        ledger_ids: posting.lines.map((item) => item.ledger_id),
      } satisfies Record<string, JsonValue>;
      await this.audit.append(transaction, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'inventory.adjustment.posted',
        entityType: 'stock_adjustment',
        entityId: id,
        requestId: actor.requestId,
        branchId: before.branch_id,
        reasonCodeId: before.reason_code_id,
        before: this.serializeHeader(before),
        after: evidence,
      });
      await this.outbox.append(transaction, {
        companyId: actor.companyId,
        aggregateType: 'stock_adjustment',
        aggregateId: id,
        eventType: 'inventory.adjustment.posted',
        requestId: actor.requestId,
        payload: evidence,
      });
      await this.idempotency.complete(transaction, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'stock_adjustment',
        resourceId: id,
      });
      return response;
    });
  }

  async cancel(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<StockAdjustmentResult> {
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.adjustment.create',
        before.warehouse_id,
        before.branch_id,
      );
      await this.assertCancellable(transaction, before, expectedVersion);
      const claim = await this.claim(transaction, actor, key, 'inventory.adjustment.cancel', {
        id,
        expected_version: expectedVersion,
      });
      if (claim.replay) return claim.responseJson as StockAdjustmentResult;
      await sql`UPDATE stock_adjustments SET status='CANCELLED',cancelled_at=now(),
        cancelled_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}`.execute(transaction);
      const response = await this.hydrate(
        await this.lock(transaction, actor.companyId, id),
        transaction,
      );
      await this.recordMutation(
        transaction,
        actor,
        claim.id,
        200,
        'cancelled',
        this.serializeHeader(before),
        response,
      );
      return response;
    });
  }

  private async canonicalLines(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    input: StockAdjustmentLineInput[],
    lockLocations = false,
  ): Promise<Array<StockAdjustmentLineInput & { qty_delta_base: string }>> {
    if (input.length === 0 || input.length > 200) {
      throw AppError.validation('lines', 'ITEM_COUNT', 'Adjustment must contain 1 to 200 lines');
    }
    const seen = new Set<string>();
    const result: Array<StockAdjustmentLineInput & { qty_delta_base: string }> = [];
    for (const line of input) {
      const key = `${line.sku_id}:${line.stock_location_id}`;
      if (seen.has(key)) {
        throw AppError.validation('lines', 'DUPLICATE_DIMENSION', 'Duplicate SKU/location line');
      }
      seen.add(key);
      const reference = await sql<ConversionRow>`SELECT location.branch_id,location.warehouse_id,
        sku_unit.conversion_to_base::text,unit.decimal_scale
        FROM product_skus sku
        JOIN stock_locations location ON location.company_id=sku.company_id
          AND location.id=${line.stock_location_id}
        JOIN sku_units sku_unit ON sku_unit.company_id=sku.company_id
          AND sku_unit.sku_id=sku.id AND sku_unit.id=${line.sku_unit_id}
        JOIN units unit ON unit.company_id=sku_unit.company_id AND unit.id=sku_unit.unit_id
        WHERE sku.company_id=${companyId} AND sku.id=${line.sku_id}
          AND sku.active=true AND sku.deleted_at IS NULL
          AND location.warehouse_id=${warehouseId} AND location.location_type='WAREHOUSE'
          AND location.active=true AND location.deleted_at IS NULL
          AND sku_unit.active=true AND sku_unit.deleted_at IS NULL
          AND sku_unit.effective_from<=now()
          AND (sku_unit.effective_to IS NULL OR sku_unit.effective_to>now())
          AND unit.active=true AND unit.deleted_at IS NULL${lockLocations ? sql` FOR SHARE OF location NOWAIT` : sql``}`.execute(
        transaction,
      );
      const row = reference.rows[0];
      if (!row)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Adjustment line reference not found');
      if (line.reason_code_id) await this.reason(transaction, companyId, line.reason_code_id);
      const quantity = this.canonicalVariableDecimal(line.quantity_delta, row.decimal_scale);
      const qtyBase = this.multiplyExact(quantity, row.conversion_to_base, 4);
      if (qtyBase === '0.0000') {
        throw AppError.validation(
          'quantity_delta',
          'NON_ZERO_REQUIRED',
          'Quantity delta cannot be zero',
        );
      }
      result.push({
        ...line,
        quantity_delta: quantity,
        qty_delta_base: qtyBase,
        reason_code_id: line.reason_code_id ?? null,
        note: line.note?.trim() || null,
      });
    }
    return result;
  }

  private async replaceLines(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    adjustmentId: string,
    lines: Array<StockAdjustmentLineInput & { qty_delta_base: string }>,
  ): Promise<void> {
    for (const [index, line] of lines.entries()) {
      await sql`INSERT INTO stock_adjustment_items(
        id,company_id,stock_adjustment_id,line_no,sku_id,stock_location_id,sku_unit_id,
        quantity_delta,qty_delta_base,reason_code_id,note,created_by,updated_by
      ) VALUES (
        ${randomUUID()},${actor.companyId},${adjustmentId},${index + 1},${line.sku_id},
        ${line.stock_location_id},${line.sku_unit_id},${line.quantity_delta}::numeric(19,4),
        ${line.qty_delta_base}::numeric(19,4),${line.reason_code_id ?? null},${line.note ?? null},
        ${actor.userId},${actor.userId}
      )`.execute(transaction);
    }
  }

  private canonicalCreate(input: StockAdjustmentCreateInput): StockAdjustmentCreateInput {
    const type = input.adjustment_type.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,15}$/u.test(type)) {
      throw AppError.validation('adjustment_type', 'INVALID', 'Adjustment type is invalid');
    }
    return { ...input, adjustment_type: type, notes: input.notes?.trim() || null };
  }

  private canonicalUpdate(input: StockAdjustmentUpdateInput): StockAdjustmentUpdateInput {
    if (
      input.reason_code_id === undefined &&
      input.notes === undefined &&
      input.lines === undefined
    ) {
      throw AppError.validation('body', 'EMPTY_UPDATE', 'At least one mutable field is required');
    }
    return {
      ...input,
      ...(input.notes === undefined ? {} : { notes: input.notes?.trim() || null }),
    };
  }

  private async warehouse(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    lock = false,
  ): Promise<{ branch_id: string }> {
    const result = await sql<{
      branch_id: string;
    }>`SELECT warehouse.branch_id FROM warehouses warehouse
      JOIN branches branch ON branch.company_id=warehouse.company_id AND branch.id=warehouse.branch_id
      WHERE warehouse.company_id=${companyId} AND warehouse.id=${warehouseId}
        AND warehouse.active=true AND warehouse.deleted_at IS NULL
        AND branch.active=true AND branch.deleted_at IS NULL${lock ? sql` FOR SHARE OF warehouse,branch NOWAIT` : sql``}`.execute(
      transaction,
    );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Warehouse not found');
    return result.rows[0];
  }

  private async reason(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    reasonCodeId: string,
  ): Promise<void> {
    const result = await sql<{ valid: boolean }>`SELECT EXISTS(SELECT 1 FROM reason_codes
      WHERE company_id=${companyId} AND id=${reasonCodeId} AND upper(module)='INVENTORY'
        AND active=true AND deleted_at IS NULL) AS valid`.execute(transaction);
    if (!result.rows[0]?.valid)
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Reason code not found');
  }

  private async read(companyId: string, id: string): Promise<AdjustmentRow> {
    const result = await sql<AdjustmentRow>`SELECT * FROM stock_adjustments
      WHERE company_id=${companyId} AND id=${id}`.execute(this.db);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async lock(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<AdjustmentRow> {
    const result = await sql<AdjustmentRow>`SELECT * FROM stock_adjustments
      WHERE company_id=${companyId} AND id=${id} FOR UPDATE`.execute(transaction);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async lines(
    executor: Database | Transaction<DatabaseSchema>,
    companyId: string,
    adjustmentId: string,
  ): Promise<AdjustmentLineRow[]> {
    return sql<AdjustmentLineRow>`SELECT id,stock_adjustment_id,line_no,sku_id,stock_location_id,
      sku_unit_id,quantity_delta::text,qty_delta_base::text,reason_code_id,note,
      inventory_posting_id,inventory_ledger_id FROM stock_adjustment_items
      WHERE company_id=${companyId} AND stock_adjustment_id=${adjustmentId}
      ORDER BY line_no`
      .execute(executor)
      .then((result) => result.rows);
  }

  private async hydrate(
    row: AdjustmentRow,
    executor: Database | Transaction<DatabaseSchema> = this.db,
  ): Promise<StockAdjustmentResult> {
    const lines = await this.lines(executor, row.company_id, row.id);
    const postingIds = [
      ...new Set(
        lines.flatMap((line) =>
          line.inventory_posting_id === null ? [] : [line.inventory_posting_id],
        ),
      ),
    ];
    if (postingIds.length > 1) {
      throw new AppError(409, 'STATE_CONFLICT', 'Adjustment has inconsistent posting evidence');
    }
    const approvalStatus = await this.linkedApprovalStatus(executor, row);
    const effectiveWorkflowLabel =
      row.status === 'PENDING_APPROVAL' &&
      approvalStatus &&
      ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(approvalStatus)
        ? approvalStatus
        : row.status;
    return {
      ...this.serializeHeader(row),
      approval_status: approvalStatus,
      effective_workflow_label: effectiveWorkflowLabel,
      inventory_posting_id: postingIds[0] ?? null,
      lines: lines.map((line) => ({ ...line })),
    } as unknown as StockAdjustmentResult;
  }

  private serializeHeader(
    row: AdjustmentRow,
  ): Omit<
    StockAdjustmentResult,
    'lines' | 'approval_status' | 'effective_workflow_label' | 'inventory_posting_id'
  > {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
  }

  private assertVersion(row: AdjustmentRow, expected: number): void {
    if (row.version_no !== expected)
      throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
  }

  private async assertEditable(
    transaction: Transaction<DatabaseSchema>,
    row: AdjustmentRow,
    expected: number,
  ): Promise<string | null> {
    this.assertVersion(row, expected);
    if (row.status === 'DRAFT') return null;
    const approvalStatus = await this.linkedApprovalStatus(transaction, row);
    if (
      row.status === 'PENDING_APPROVAL' &&
      row.approval_request_id &&
      (approvalStatus === 'REJECTED' || approvalStatus === 'RETURNED')
    ) {
      return row.approval_request_id;
    }
    throw new AppError(409, 'STATE_CONFLICT', 'Stock adjustment is not editable');
  }

  private async assertCancellable(
    transaction: Transaction<DatabaseSchema>,
    row: AdjustmentRow,
    expected: number,
  ): Promise<void> {
    this.assertVersion(row, expected);
    if (row.status === 'DRAFT') return;
    const approvalStatus = await this.linkedApprovalStatus(transaction, row);
    if (
      row.status === 'PENDING_APPROVAL' &&
      ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(approvalStatus ?? '')
    ) {
      return;
    }
    throw new AppError(409, 'STATE_CONFLICT', 'Stock adjustment cannot be cancelled');
  }

  private async linkedApprovalStatus(
    executor: Database | Transaction<DatabaseSchema>,
    row: AdjustmentRow,
  ): Promise<ApprovalRequestStatus | null> {
    if (!row.approval_request_id) return null;
    const result = await sql<{ status: ApprovalRequestStatus }>`SELECT status
      FROM approval_requests
      WHERE company_id=${row.company_id} AND id=${row.approval_request_id}`.execute(executor);
    return result.rows[0]?.status ?? null;
  }

  private async assertPermission(actor: ActorContext, permission: string): Promise<void> {
    if (!(await this.access.hasPermission(actor, permission))) {
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    }
  }

  private async assertScope(
    actor: ActorContext,
    branchId: string,
    warehouseId: string,
  ): Promise<void> {
    const scopes = await this.access.scopes(actor);
    if (!this.access.isContextAllowed(scopes, actor.companyId, branchId, warehouseId)) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    }
  }

  private async assertAuthorized(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    permission: string,
    warehouseId: string,
    branchId?: string,
  ): Promise<{ branch_id: string }> {
    if (!(await this.access.hasPermission(actor, permission, transaction))) {
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    }
    const warehouse = branchId
      ? { branch_id: branchId }
      : await this.warehouse(transaction, actor.companyId, warehouseId);
    const scopes = await this.access.scopes(actor, transaction);
    if (!this.access.isContextAllowed(scopes, actor.companyId, warehouse.branch_id, warehouseId)) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Warehouse scope is not permitted');
    }
    return warehouse;
  }

  private claim(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    key: string,
    scope: string,
    payload: unknown,
  ) {
    return this.idempotency.claim(transaction, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash: this.idempotency.requestHash(payload),
    });
  }

  private async recordMutation(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    idempotencyId: string,
    responseCode: number,
    action: string,
    before: JsonValue,
    response: StockAdjustmentResult,
  ): Promise<void> {
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: `inventory.adjustment.${action}`,
      entityType: 'stock_adjustment',
      entityId: response.id,
      requestId: actor.requestId,
      branchId: response.branch_id,
      reasonCodeId: response.reason_code_id,
      ...(before === null ? {} : { before }),
      after: response,
    });
    await this.idempotency.complete(transaction, {
      id: idempotencyId,
      actorId: actor.userId,
      responseCode,
      responseJson: response,
      resourceType: 'stock_adjustment',
      resourceId: response.id,
    });
  }

  private parseDecimal(value: string): DecimalParts {
    if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value.trim())) {
      throw AppError.validation(
        'quantity_delta',
        'INVALID_DECIMAL',
        'Quantity must be an exact decimal string',
      );
    }
    const raw = value.trim();
    const negative = raw.startsWith('-');
    const unsigned = negative ? raw.slice(1) : raw;
    const [integer = '0', fraction = ''] = unsigned.split('.');
    return {
      coefficient: BigInt(`${negative ? '-' : ''}${integer}${fraction}`),
      scale: fraction.length,
    };
  }

  private canonicalVariableDecimal(value: string, maxScale: number): string {
    const parsed = this.parseDecimal(value);
    if (parsed.scale > maxScale) {
      throw AppError.validation(
        'quantity_delta',
        'UNIT_SCALE_EXCEEDED',
        'Quantity exceeds unit decimal scale',
      );
    }
    let coefficient = parsed.coefficient;
    let scale = parsed.scale;
    while (scale > 0 && coefficient % 10n === 0n) {
      coefficient /= 10n;
      scale -= 1;
    }
    if (scale === 0) return coefficient.toString();
    return this.format({ coefficient, scale }, scale);
  }

  private multiplyExact(left: string, right: string, scale: number): string {
    const a = this.parseDecimal(left);
    const b = this.parseDecimal(right);
    return this.format(
      { coefficient: a.coefficient * b.coefficient, scale: a.scale + b.scale },
      scale,
    );
  }

  private format(value: DecimalParts, scale: number): string {
    let coefficient = value.coefficient;
    if (value.scale > scale) {
      const divisor = 10n ** BigInt(value.scale - scale);
      if (coefficient % divisor !== 0n) {
        throw AppError.validation(
          'quantity_delta',
          'NON_EXACT_BASE_QUANTITY',
          'Conversion is not exact at base precision',
        );
      }
      coefficient /= divisor;
    } else if (value.scale < scale) {
      coefficient *= 10n ** BigInt(scale - value.scale);
    }
    if (scale === 0) {
      if ((coefficient < 0n ? -coefficient : coefficient).toString().length > 15) {
        throw AppError.validation('quantity_delta', 'NUMERIC_OVERFLOW', 'Quantity is too large');
      }
      return coefficient.toString();
    }
    const negative = coefficient < 0n;
    const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
    const integer = digits.slice(0, -scale) || '0';
    if (integer.length > 15)
      throw AppError.validation('quantity_delta', 'NUMERIC_OVERFLOW', 'Quantity is too large');
    return `${negative ? '-' : ''}${integer}.${digits.slice(-scale)}`;
  }

  private encodeCursor(value: { createdAt: string; id: string }): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  }

  private decodeCursor(value: string): { createdAt: string; id: string } {
    try {
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Record<
        string,
        unknown
      >;
      if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') throw new Error();
      return { createdAt: parsed.createdAt, id: parsed.id };
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
