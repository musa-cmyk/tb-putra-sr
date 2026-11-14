import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalRequestStatus,
  Database,
  DatabaseSchema,
  JsonValue,
  StockOpnameStatus,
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
  STOCK_OPNAME_ACTION,
  STOCK_OPNAME_PAYLOAD_SCHEMA_VERSION,
  STOCK_OPNAME_SUBJECT_TYPE,
} from './stock-opname-approval.adapter.js';

export interface StockOpnameCreateInput {
  warehouse_id: string;
  reason_code_id: string;
  notes?: string | null | undefined;
  freeze_movement?: boolean | undefined;
  lines: Array<{ sku_id: string; stock_location_id: string }>;
}

export interface StockOpnameCountInput {
  lines: Array<{
    line_id: string;
    counted_qty_base: string;
    reason_code_id?: string | null | undefined;
    note?: string | null | undefined;
  }>;
}

interface OpnameRow {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  notes: string | null;
  status: StockOpnameStatus;
  count_mode: 'SELECTED';
  freeze_movement: boolean;
  snapshot_at: Date;
  started_at: Date;
  submitted_at: Date | null;
  submitted_by: string | null;
  approval_request_id: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  completed_at: Date | null;
  inventory_posting_id: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  correlation_id: string;
  version_no: number;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string | null;
}

interface OpnameLineRow {
  id: string;
  stock_opname_id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  system_qty_base: string;
  system_balance_version: number;
  snapshot_last_ledger_id: string | null;
  counted_qty_base: string | null;
  variance_qty_base: string | null;
  reason_code_id: string | null;
  note: string | null;
  inventory_ledger_id: string | null;
}

interface SnapshotRow {
  sku_id: string;
  stock_location_id: string;
  sku_unit_id: string;
  branch_id: string;
  qty_balance: string;
  version_no: number;
  last_ledger_id: string | null;
}

export interface StockOpnameResult extends Record<string, JsonValue> {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  status: StockOpnameStatus;
  approval_status: ApprovalRequestStatus | null;
  effective_workflow_label: StockOpnameStatus | 'REJECTED' | 'RETURNED' | 'EXPIRED';
  version_no: number;
  lines: Array<Record<string, JsonValue>>;
}

@Injectable()
export class StockOpnameService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly approvals: ApprovalRequestService,
    private readonly posting: InventoryPostingService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async list(
    actor: ActorContext,
    input: { pageSize: number; cursor?: string; status?: StockOpnameStatus; warehouseId?: string },
  ): Promise<{ items: StockOpnameResult[]; next: string | null }> {
    await this.assertPermission(actor, 'inventory.opname.read');
    const cursor = input.cursor ? this.decodeCursor(input.cursor) : null;
    const rows = await sql<OpnameRow>`WITH effective_scopes AS MATERIALIZED (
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
      SELECT opname.* FROM stock_opnames opname
      WHERE opname.company_id=${actor.companyId}
        AND EXISTS (
          SELECT 1 FROM effective_scopes scope WHERE scope.effect='ALLOW' AND (
            (scope.scope_type='COMPANY' AND scope.scope_id=opname.company_id)
            OR (scope.scope_type='BRANCH' AND scope.scope_id=opname.branch_id)
            OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=opname.warehouse_id)
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM effective_scopes scope WHERE scope.effect='DENY' AND (
            (scope.scope_type='COMPANY' AND scope.scope_id=opname.company_id)
            OR (scope.scope_type='BRANCH' AND scope.scope_id=opname.branch_id)
            OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=opname.warehouse_id)
          )
        )
        ${input.status ? sql`AND opname.status=${input.status}` : sql``}
        ${input.warehouseId ? sql`AND opname.warehouse_id=${input.warehouseId}` : sql``}
        ${cursor ? sql`AND (opname.started_at,opname.id)<(${cursor.startedAt},${cursor.id}::uuid)` : sql``}
      ORDER BY opname.started_at DESC,opname.id DESC
      LIMIT ${input.pageSize + 1}`.execute(this.db);
    const page = rows.rows.slice(0, input.pageSize);
    const last = page.at(-1);
    return {
      items: await Promise.all(page.map((row) => this.hydrate(row))),
      next:
        rows.rows.length > input.pageSize && last
          ? this.encodeCursor({ startedAt: last.started_at.toISOString(), id: last.id })
          : null,
    };
  }

  async detail(actor: ActorContext, id: string): Promise<StockOpnameResult> {
    await this.assertPermission(actor, 'inventory.opname.read');
    const row = await this.read(actor.companyId, id);
    await this.assertScope(actor, row.branch_id, row.warehouse_id);
    return this.hydrate(row);
  }

  async create(
    actor: ActorContext,
    key: string,
    input: StockOpnameCreateInput,
  ): Promise<StockOpnameResult> {
    const canonical = {
      ...input,
      freeze_movement: input.freeze_movement ?? false,
      notes: input.notes?.trim() || null,
    };
    if (canonical.lines.length === 0 || canonical.lines.length > 500) {
      throw AppError.validation('lines', 'ITEM_COUNT', 'Opname must contain 1 to 500 lines');
    }
    return this.db
      .transaction()
      .execute(async (transaction) => {
        const authorized = await this.assertAuthorized(
          transaction,
          actor,
          'inventory.opname.create',
          canonical.warehouse_id,
        );
        const claim = await this.claim(
          transaction,
          actor,
          key,
          'inventory.opname.create',
          canonical,
        );
        if (claim.replay) return claim.responseJson as StockOpnameResult;
        const identity = await sql<{ id: string }>`SELECT id FROM users
        WHERE company_id=${actor.companyId} AND id=${actor.userId} AND active=true
          AND account_status='ACTIVE' AND deleted_at IS NULL FOR KEY SHARE NOWAIT`.execute(
          transaction,
        );
        if (!identity.rows[0])
          throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Actor is no longer active');
        // The existing warehouse barrier must precede shared parent rows. Creation
        // fails fast instead of holding parents while waiting for deactivation.
        await this.lockWarehouse(transaction, actor.companyId, canonical.warehouse_id, true);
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
          'inventory.opname.create',
          canonical.warehouse_id,
          warehouse.branch_id,
        );
        await this.reason(transaction, actor.companyId, canonical.reason_code_id);
        const snapshots = await this.snapshotLines(
          transaction,
          actor.companyId,
          canonical.warehouse_id,
          canonical.lines,
        );
        const now = await this.databaseTime(transaction);
        const id = randomUUID();
        await sql`INSERT INTO stock_opnames(
        id,company_id,branch_id,warehouse_id,document_no,reason_code_id,notes,count_mode,
        freeze_movement,snapshot_at,started_at,correlation_id,created_by,updated_by
      ) VALUES (
        ${id},${actor.companyId},${warehouse.branch_id},${canonical.warehouse_id},
        ${`OPN-${id.replaceAll('-', '').toUpperCase()}`},${canonical.reason_code_id},
        ${canonical.notes},'SELECTED',${canonical.freeze_movement},${now.toISOString()},
        ${now.toISOString()},${actor.requestId},${actor.userId},${actor.userId}
      )`.execute(transaction);
        for (const [index, line] of snapshots.entries()) {
          await sql`INSERT INTO stock_opname_items(
          id,company_id,stock_opname_id,line_no,sku_id,stock_location_id,sku_unit_id,
          system_qty_base,system_balance_version,snapshot_last_ledger_id,created_by,updated_by
        ) VALUES (
          ${randomUUID()},${actor.companyId},${id},${index + 1},${line.sku_id},
          ${line.stock_location_id},${line.sku_unit_id},${line.qty_balance}::numeric(19,4),
          ${line.version_no},${line.last_ledger_id},${actor.userId},${actor.userId}
        )`.execute(transaction);
        }
        const response = await this.hydrate(
          await this.lock(transaction, actor.companyId, id),
          transaction,
        );
        await this.recordMutation(transaction, actor, claim.id, 201, 'created', null, response);
        return response;
      })
      .catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Opname references are busy', false);
        throw error;
      });
  }

  async updateCounts(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
    input: StockOpnameCountInput,
  ): Promise<StockOpnameResult> {
    if (input.lines.length === 0) {
      throw AppError.validation('lines', 'MIN_ITEMS', 'At least one count is required');
    }
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.opname.count',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.opname.count', {
        id,
        expected_version: expectedVersion,
        ...input,
      });
      if (claim.replay) return claim.responseJson as StockOpnameResult;
      await this.assertCountEditable(transaction, before, expectedVersion);
      const seen = new Set<string>();
      for (const item of input.lines) {
        if (seen.has(item.line_id)) {
          throw AppError.validation('lines', 'DUPLICATE_LINE', 'Duplicate opname line');
        }
        seen.add(item.line_id);
        const quantity = this.quantity(item.counted_qty_base);
        if (item.reason_code_id)
          await this.reason(transaction, actor.companyId, item.reason_code_id);
        const updated = await sql<{ id: string }>`UPDATE stock_opname_items SET
          counted_qty_base=${quantity}::numeric(19,4),reason_code_id=${item.reason_code_id ?? null},
          note=${item.note?.trim() || null},updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND stock_opname_id=${id} AND id=${item.line_id}
          RETURNING id`.execute(transaction);
        if (!updated.rows[0]) {
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Stock opname line not found');
        }
      }
      await sql`UPDATE stock_opnames SET
        status=CASE WHEN status IN ('DRAFT','COUNTING','REVIEW') THEN 'COUNTING' ELSE status END,
        version_no=version_no+1,
        updated_at=now(),updated_by=${actor.userId}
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
        'count_updated',
        this.header(before),
        response,
      );
      return response;
    });
  }

  async review(
    actor: ActorContext,
    key: string,
    id: string,
    expectedVersion: number,
  ): Promise<StockOpnameResult> {
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.opname.review',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.opname.review', {
        id,
        expected_version: expectedVersion,
      });
      if (claim.replay) return claim.responseJson as StockOpnameResult;
      const predecessor = await this.assertReviewable(transaction, before, expectedVersion);
      const lines = await this.lines(transaction, actor.companyId, id);
      if (lines.some((line) => line.counted_qty_base === null || line.variance_qty_base === null)) {
        throw AppError.validation('lines', 'COUNT_REQUIRED', 'Every opname line must be counted');
      }
      const approval = await this.approvals.createWithinTransaction(transaction, actor, key, {
        subjectType: STOCK_OPNAME_SUBJECT_TYPE,
        subjectId: id,
        actionCode: STOCK_OPNAME_ACTION,
        payloadSchemaVersion: STOCK_OPNAME_PAYLOAD_SCHEMA_VERSION,
        expectedSubjectVersion: expectedVersion,
        supersedesApprovalRequestId: predecessor,
        proposedPayload: {
          opname_id: id,
          document_no: before.document_no,
          warehouse_id: before.warehouse_id,
          reason_code_id: before.reason_code_id,
          snapshot_at: before.snapshot_at.toISOString(),
          lines: lines.map((line) => ({
            line_id: line.id,
            sku_id: line.sku_id,
            stock_location_id: line.stock_location_id,
            system_qty_base: line.system_qty_base,
            system_balance_version: line.system_balance_version,
            counted_qty_base: line.counted_qty_base!,
            variance_qty_base: line.variance_qty_base!,
          })),
        },
      });
      await sql`UPDATE stock_opnames SET status='PENDING_APPROVAL',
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
        action: 'inventory.opname.submitted',
        entityType: 'stock_opname',
        entityId: id,
        requestId: actor.requestId,
        branchId: before.branch_id,
        before: this.header(before),
        after: response,
      });
      await this.idempotency.complete(transaction, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'stock_opname',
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
  ): Promise<StockOpnameResult> {
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.opname.post',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.opname.post', {
        id,
        expected_version: expectedVersion,
      });
      if (claim.replay) return claim.responseJson as StockOpnameResult;
      this.assertVersion(before, expectedVersion);
      if (before.status !== 'APPROVED' || !before.approval_request_id) {
        throw new AppError(409, 'STATE_CONFLICT', 'Only an approved stock opname may be posted');
      }
      const approval = await this.linkedApprovalStatus(transaction, before);
      if (approval !== 'APPROVED') {
        throw new AppError(409, 'STATE_CONFLICT', 'Stock opname approval is not approved');
      }
      const lines = await this.lines(transaction, actor.companyId, id);
      await this.lockSnapshotDimensions(transaction, actor.companyId, lines);
      await this.lockWarehouse(transaction, actor.companyId, before.warehouse_id);
      await this.assertSnapshotCurrent(transaction, actor.companyId, lines);
      const nonZero = lines.filter((line) => line.variance_qty_base !== '0.0000');
      let postingId: string | null = null;
      if (nonZero.length > 0) {
        const occurredAt = new Date().toISOString();
        const commands: InventoryPostingCommand[] = nonZero.map((line) => ({
          posting_type: 'STOCK_OPNAME',
          movement_type: 'OPNAME_VARIANCE',
          stock_location_id: line.stock_location_id,
          sku_id: line.sku_id,
          sku_unit_id: line.sku_unit_id,
          quantity: line.variance_qty_base!,
          occurred_at: occurredAt,
          reference_type: 'STOCK_OPNAME',
          reference_id: id,
          reference_line_id: line.id,
          reason_code_id: line.reason_code_id ?? before.reason_code_id,
          correlation_id: before.correlation_id,
        }));
        const posted = await this.posting.postBatchWithinTransaction(
          transaction,
          actor,
          `opname:${id}`,
          commands,
        );
        postingId = posted.posting_id;
        for (const [index, line] of nonZero.entries()) {
          await sql`UPDATE stock_opname_items SET inventory_ledger_id=${posted.lines[index]!.ledger_id},
            updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${line.id}`.execute(transaction);
        }
      }
      await sql`UPDATE stock_opnames SET status='POSTED',completed_at=now(),
        inventory_posting_id=${postingId},version_no=version_no+1,updated_at=now(),
        updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        transaction,
      );
      const response = await this.hydrate(
        await this.lock(transaction, actor.companyId, id),
        transaction,
      );
      await this.audit.append(transaction, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'inventory.opname.posted',
        entityType: 'stock_opname',
        entityId: id,
        requestId: actor.requestId,
        branchId: before.branch_id,
        reasonCodeId: before.reason_code_id,
        before: this.header(before),
        after: response,
      });
      await this.outbox.append(transaction, {
        companyId: actor.companyId,
        aggregateType: 'stock_opname',
        aggregateId: id,
        eventType: 'inventory.opname_posted',
        requestId: actor.requestId,
        payload: {
          opname_id: id,
          status: 'POSTED',
          inventory_posting_id: postingId,
          posted_variance_lines: nonZero.length,
        },
      });
      await this.idempotency.complete(transaction, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'stock_opname',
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
  ): Promise<StockOpnameResult> {
    return this.db.transaction().execute(async (transaction) => {
      const before = await this.lock(transaction, actor.companyId, id);
      await this.assertAuthorized(
        transaction,
        actor,
        'inventory.opname.create',
        before.warehouse_id,
        before.branch_id,
      );
      const claim = await this.claim(transaction, actor, key, 'inventory.opname.cancel', {
        id,
        expected_version: expectedVersion,
      });
      if (claim.replay) return claim.responseJson as StockOpnameResult;
      await this.assertCancellable(transaction, before, expectedVersion);
      await sql`UPDATE stock_opnames SET status='CANCELLED',cancelled_at=now(),
        cancelled_by=${actor.userId},version_no=version_no+1,updated_at=now(),
        updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        transaction,
      );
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
        this.header(before),
        response,
      );
      return response;
    });
  }

  private async snapshotLines(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    input: Array<{ sku_id: string; stock_location_id: string }>,
  ): Promise<SnapshotRow[]> {
    const seen = new Set<string>();
    const rows: SnapshotRow[] = [];
    for (const line of input) {
      const dimension = `${line.sku_id}:${line.stock_location_id}`;
      if (seen.has(dimension)) {
        throw AppError.validation('lines', 'DUPLICATE_DIMENSION', 'Duplicate SKU/location line');
      }
      seen.add(dimension);
      const result =
        await sql<SnapshotRow>`SELECT sku.id AS sku_id,location.id AS stock_location_id,
        base.id AS sku_unit_id,location.branch_id,COALESCE(balance.qty_balance,0)::text AS qty_balance,
        COALESCE(balance.version_no,0)::int AS version_no,balance.last_ledger_id
        FROM product_skus sku
        JOIN stock_locations location ON location.company_id=sku.company_id
          AND location.id=${line.stock_location_id}
        JOIN sku_units base ON base.company_id=sku.company_id AND base.sku_id=sku.id
          AND base.unit_id=sku.base_unit_id AND base.revision_no=1 AND base.active=true
          AND base.deleted_at IS NULL
        LEFT JOIN stock_balances balance ON balance.company_id=sku.company_id
          AND balance.sku_id=sku.id AND balance.stock_location_id=location.id
        WHERE sku.company_id=${companyId} AND sku.id=${line.sku_id}
          AND sku.active=true AND sku.deleted_at IS NULL
          AND location.warehouse_id=${warehouseId} AND location.location_type='WAREHOUSE'
          AND location.active=true AND location.deleted_at IS NULL FOR SHARE OF location NOWAIT`.execute(
          transaction,
        );
      const row = result.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Opname line reference not found');
      rows.push(row);
    }
    return rows;
  }

  private async assertSnapshotCurrent(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    lines: OpnameLineRow[],
  ): Promise<void> {
    for (const line of lines) {
      const current = await sql<{
        qty_balance: string;
        version_no: number;
        last_ledger_id: string | null;
      }>`SELECT qty_balance::text,version_no,last_ledger_id FROM stock_balances
        WHERE company_id=${companyId} AND sku_id=${line.sku_id}
          AND stock_location_id=${line.stock_location_id} FOR UPDATE`.execute(transaction);
      const row = current.rows[0] ?? {
        qty_balance: '0.0000',
        version_no: 0,
        last_ledger_id: null,
      };
      if (
        row.qty_balance !== line.system_qty_base ||
        row.version_no !== line.system_balance_version ||
        row.last_ledger_id !== line.snapshot_last_ledger_id
      ) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'Stock changed after opname snapshot; recount is required',
        );
      }
    }
  }

  private async assertCountEditable(
    transaction: Transaction<DatabaseSchema>,
    row: OpnameRow,
    expected: number,
  ): Promise<void> {
    this.assertVersion(row, expected);
    if (['DRAFT', 'COUNTING', 'REVIEW'].includes(row.status)) return;
    const approval = await this.linkedApprovalStatus(transaction, row);
    if (row.status === 'PENDING_APPROVAL' && (approval === 'REJECTED' || approval === 'RETURNED'))
      return;
    throw new AppError(409, 'STATE_CONFLICT', 'Stock opname counts are not editable');
  }

  private async assertReviewable(
    transaction: Transaction<DatabaseSchema>,
    row: OpnameRow,
    expected: number,
  ): Promise<string | null> {
    this.assertVersion(row, expected);
    if (['DRAFT', 'COUNTING', 'REVIEW'].includes(row.status)) return null;
    const approval = await this.linkedApprovalStatus(transaction, row);
    if (
      row.status === 'PENDING_APPROVAL' &&
      row.approval_request_id &&
      (approval === 'REJECTED' || approval === 'RETURNED')
    )
      return row.approval_request_id;
    throw new AppError(409, 'STATE_CONFLICT', 'Stock opname cannot be submitted for review');
  }

  private async assertCancellable(
    transaction: Transaction<DatabaseSchema>,
    row: OpnameRow,
    expected: number,
  ): Promise<void> {
    this.assertVersion(row, expected);
    if (['DRAFT', 'COUNTING', 'REVIEW'].includes(row.status)) return;
    const approval = await this.linkedApprovalStatus(transaction, row);
    if (
      row.status === 'PENDING_APPROVAL' &&
      ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(approval ?? '')
    )
      return;
    throw new AppError(409, 'STATE_CONFLICT', 'Stock opname cannot be cancelled');
  }

  private async hydrate(
    row: OpnameRow,
    executor: Database | Transaction<DatabaseSchema> = this.db,
  ): Promise<StockOpnameResult> {
    const approval = await this.linkedApprovalStatus(executor, row);
    const effective =
      row.status === 'PENDING_APPROVAL' &&
      approval &&
      ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(approval)
        ? approval
        : row.status;
    return {
      ...this.header(row),
      approval_status: approval,
      effective_workflow_label: effective,
      lines: (await this.lines(executor, row.company_id, row.id)).map((line) => ({ ...line })),
    } as unknown as StockOpnameResult;
  }

  private async lines(
    executor: Database | Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<OpnameLineRow[]> {
    return sql<OpnameLineRow>`SELECT id,stock_opname_id,line_no,sku_id,stock_location_id,
      sku_unit_id,system_qty_base::text,system_balance_version,snapshot_last_ledger_id,
      counted_qty_base::text,variance_qty_base::text,reason_code_id,note,inventory_ledger_id
      FROM stock_opname_items WHERE company_id=${companyId} AND stock_opname_id=${id}
      ORDER BY line_no`
      .execute(executor)
      .then((result) => result.rows);
  }

  private header(row: OpnameRow): Record<string, JsonValue> {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
  }

  private async linkedApprovalStatus(
    executor: Database | Transaction<DatabaseSchema>,
    row: OpnameRow,
  ): Promise<ApprovalRequestStatus | null> {
    if (!row.approval_request_id) return null;
    const result = await sql<{ status: ApprovalRequestStatus }>`SELECT status FROM approval_requests
      WHERE company_id=${row.company_id} AND id=${row.approval_request_id}`.execute(executor);
    return result.rows[0]?.status ?? null;
  }

  private assertVersion(row: OpnameRow, expected: number): void {
    if (row.version_no !== expected) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
    }
  }

  private quantity(value: string): string {
    const match = /^(0|[1-9]\d*)(?:\.(\d{1,4}))?$/u.exec(value.trim());
    if (!match) {
      throw AppError.validation(
        'counted_qty_base',
        'INVALID_QUANTITY',
        'Count must be a non-negative exact decimal with at most four decimals',
      );
    }
    return `${match[1]}.${(match[2] ?? '').padEnd(4, '0')}`;
  }

  private async read(companyId: string, id: string): Promise<OpnameRow> {
    const result = await sql<OpnameRow>`SELECT * FROM stock_opnames
      WHERE company_id=${companyId} AND id=${id}`.execute(this.db);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async lock(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<OpnameRow> {
    const result = await sql<OpnameRow>`SELECT * FROM stock_opnames
      WHERE company_id=${companyId} AND id=${id} FOR UPDATE`.execute(transaction);
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
    return result.rows[0];
  }

  private async warehouse(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    lock = false,
  ): Promise<{ branch_id: string }> {
    const result = await sql<{ branch_id: string }>`SELECT warehouse.branch_id
      FROM warehouses warehouse JOIN branches branch ON branch.company_id=warehouse.company_id
        AND branch.id=warehouse.branch_id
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
    if (!result.rows[0]?.valid) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Reason not found');
  }

  private async lockWarehouse(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    tryOnly = false,
  ): Promise<void> {
    if (tryOnly) {
      const result = await sql<{
        locked: boolean;
      }>`SELECT pg_try_advisory_xact_lock(hashtextextended(
        ${`inventory-warehouse:${companyId}:${warehouseId}`},0
      )) AS locked`.execute(transaction);
      if (result.rows[0]?.locked !== true)
        throw new AppError(409, 'STATE_CONFLICT', 'Warehouse is busy', false);
      return;
    }
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${`inventory-warehouse:${companyId}:${warehouseId}`},0
    ))`.execute(transaction);
  }

  private async lockSnapshotDimensions(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    lines: OpnameLineRow[],
  ): Promise<void> {
    const keys = [
      ...new Set(
        lines.map(
          (line) => `inventory-balance:${companyId}:${line.stock_location_id}:${line.sku_id}`,
        ),
      ),
    ].sort();
    for (const key of keys) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(transaction);
    }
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
    claimId: string,
    responseCode: number,
    action: string,
    before: JsonValue,
    response: StockOpnameResult,
  ): Promise<void> {
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: `inventory.opname.${action}`,
      entityType: 'stock_opname',
      entityId: response.id,
      requestId: actor.requestId,
      branchId: response.branch_id,
      reasonCodeId: response.reason_code_id,
      ...(before === null ? {} : { before }),
      after: response,
    });
    await this.idempotency.complete(transaction, {
      id: claimId,
      actorId: actor.userId,
      responseCode,
      responseJson: response,
      resourceType: 'stock_opname',
      resourceId: response.id,
    });
  }

  private databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    return sql<{ now: Date }>`SELECT now() AS now`.execute(transaction).then((r) => r.rows[0]!.now);
  }

  private encodeCursor(value: { startedAt: string; id: string }): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  }

  private decodeCursor(value: string): { startedAt: string; id: string } {
    try {
      const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as {
        startedAt?: unknown;
        id?: unknown;
      };
      if (typeof parsed.startedAt !== 'string' || typeof parsed.id !== 'string') throw new Error();
      return { startedAt: parsed.startedAt, id: parsed.id };
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
