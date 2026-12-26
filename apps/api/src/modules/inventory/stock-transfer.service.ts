import { randomUUID } from 'node:crypto';
import { transferTransitQuery } from './stock-transfer-evidence.js';
import { lockTransferPostingOrganizations } from './stock-transfer-organization-guard.js';
import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalRequestStatus,
  Database,
  DatabaseSchema,
  JsonValue,
  StockTransferStatus,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { InventoryPostingService, type TransferPostingPair } from './inventory-posting.service.js';
import {
  STOCK_TRANSFER_ACTION,
  STOCK_TRANSFER_PAYLOAD_SCHEMA_VERSION,
  STOCK_TRANSFER_SUBJECT_TYPE,
} from './stock-transfer-approval.adapter.js';
import {
  TRANSFER_DISCREPANCY_ACTION,
  TRANSFER_DISCREPANCY_SCHEMA_VERSION,
  TRANSFER_DISCREPANCY_SUBJECT_TYPE,
} from './stock-transfer-discrepancy-approval.adapter.js';
import {
  isPositiveTransferQuantity,
  isZeroTransferQuantity,
  subtractTransferQuantities,
  sumTransferQuantities,
  transferQuantitiesEqual,
} from './stock-transfer-quantity.js';

interface TransferRow {
  id: string;
  company_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
  document_no: string;
  reason_code_id: string;
  notes: string | null;
  status: StockTransferStatus;
  approval_request_id: string | null;
  requested_at: Date | null;
  requested_by: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  completed_at: Date | null;
  completed_by: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  correlation_id: string;
  version_no: number;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string | null;
}
interface TransferLineRow {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  line_no: number;
  sku_id: string;
  sku_unit_id: string;
  source_stock_location_id: string;
  destination_stock_location_id: string;
  quantity: string;
  requested_qty_base: string;
  shipped_qty_base: string;
  received_qty_base: string;
  accounted_qty_base: string;
}
interface CanonicalLine {
  id: string;
  sku_id: string;
  sku_unit_id: string;
  source_stock_location_id: string;
  destination_stock_location_id: string;
  quantity: string;
  requested_qty_base: string;
}
export interface TransferCreateInput {
  source_warehouse_id: string;
  destination_warehouse_id: string;
  reason_code_id: string;
  notes?: string | null | undefined;
  lines: Array<{
    sku_id: string;
    sku_unit_id: string;
    source_stock_location_id: string;
    destination_stock_location_id: string;
    quantity: string;
  }>;
}
export interface DispatchInput {
  dispatch_id: string;
  lines: Array<{ line_id: string; quantity_base: string }>;
}
export interface ReceiptInput {
  receipt_id: string;
  lines: Array<{
    line_id: string;
    accepted_qty_base: string;
    damaged_qty_base?: string | undefined;
    rejected_qty_base?: string | undefined;
    shortage_qty_base?: string | undefined;
    overage_qty_base?: string | undefined;
    reason_code_id?: string | undefined;
    notes?: string | undefined;
  }>;
}
export interface TransferView extends Record<string, JsonValue> {
  id: string;
  source_branch_id: string;
  reason_code_id: string;
  status: StockTransferStatus;
  version_no: number;
}
export interface TransferDiscrepancyView extends Record<string, JsonValue> {
  id: string;
  stock_transfer_id: string;
  category: string;
  quantity_base: string;
  status: string;
  version_no: number;
}

@Injectable()
export class StockTransferService {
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
    input: { pageSize: number; cursor?: string; status?: StockTransferStatus },
  ): Promise<{ items: TransferView[]; next: string | null }> {
    await this.assertPermission(actor, 'transfer.read');
    const cursor = input.cursor ? this.decodeCursor(input.cursor) : null;
    const result = await sql<TransferRow>`WITH effective_scopes AS MATERIALIZED (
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
      SELECT transfer.* FROM stock_transfers transfer
      WHERE transfer.company_id=${actor.companyId}
        AND (
          (
            EXISTS (
              SELECT 1 FROM effective_scopes scope WHERE scope.effect='ALLOW' AND (
                (scope.scope_type='COMPANY' AND scope.scope_id=transfer.company_id)
                OR (scope.scope_type='BRANCH' AND scope.scope_id=transfer.source_branch_id)
                OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=transfer.source_warehouse_id)
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM effective_scopes scope WHERE scope.effect='DENY' AND (
                (scope.scope_type='COMPANY' AND scope.scope_id=transfer.company_id)
                OR (scope.scope_type='BRANCH' AND scope.scope_id=transfer.source_branch_id)
                OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=transfer.source_warehouse_id)
              )
            )
          )
          OR (
            EXISTS (
              SELECT 1 FROM effective_scopes scope WHERE scope.effect='ALLOW' AND (
                (scope.scope_type='COMPANY' AND scope.scope_id=transfer.company_id)
                OR (scope.scope_type='BRANCH' AND scope.scope_id=transfer.destination_branch_id)
                OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=transfer.destination_warehouse_id)
              )
            )
            AND NOT EXISTS (
              SELECT 1 FROM effective_scopes scope WHERE scope.effect='DENY' AND (
                (scope.scope_type='COMPANY' AND scope.scope_id=transfer.company_id)
                OR (scope.scope_type='BRANCH' AND scope.scope_id=transfer.destination_branch_id)
                OR (scope.scope_type='WAREHOUSE' AND scope.scope_id=transfer.destination_warehouse_id)
              )
            )
          )
        )
        ${input.status ? sql`AND transfer.status=${input.status}` : sql``}
        ${cursor ? sql`AND (transfer.created_at,transfer.id)<(${cursor.at},${cursor.id}::uuid)` : sql``}
      ORDER BY transfer.created_at DESC,transfer.id DESC
      LIMIT ${input.pageSize + 1}`.execute(this.db);
    const page = result.rows.slice(0, input.pageSize);
    return {
      items: await Promise.all(page.map((row) => this.hydrate(row))),
      next:
        result.rows.length > input.pageSize && page.at(-1)
          ? this.encodeCursor({ at: page.at(-1)!.created_at.toISOString(), id: page.at(-1)!.id })
          : null,
    };
  }

  async detail(actor: ActorContext, id: string): Promise<TransferView> {
    await this.assertPermission(actor, 'transfer.read');
    const row = await this.read(actor.companyId, id);
    await this.assertEitherScope(actor, row);
    return this.hydrate(row);
  }

  async create(
    actor: ActorContext,
    key: string,
    input: TransferCreateInput,
  ): Promise<TransferView> {
    return this.db
      .transaction()
      .execute(async (trx) => {
        const source = await this.warehouse(trx, actor.companyId, input.source_warehouse_id);
        const destination = await this.warehouse(
          trx,
          actor.companyId,
          input.destination_warehouse_id,
        );
        if (source.id === destination.id)
          throw AppError.validation(
            'destination_warehouse_id',
            'DISTINCT',
            'Source and destination warehouses must differ',
          );
        await this.assertAuthorized(trx, actor, 'transfer.create', source.branch_id, source.id);
        if (input.lines.length === 0 || input.lines.length > 500)
          throw AppError.validation('lines', 'ITEM_COUNT', 'Transfer must contain 1 to 500 lines');
        const canonical = await this.resolveLines(
          trx,
          actor.companyId,
          source.id,
          destination.id,
          input.lines,
        );
        const claim = await this.claim(trx, actor, key, 'transfer.create', {
          ...input,
          lines: canonical.map((line) => ({
            sku_id: line.sku_id,
            sku_unit_id: line.sku_unit_id,
            source_stock_location_id: line.source_stock_location_id,
            destination_stock_location_id: line.destination_stock_location_id,
            quantity: line.quantity,
            requested_qty_base: line.requested_qty_base,
          })),
        });
        if (claim.replay) return claim.responseJson as TransferView;
        await this.lockDraftReferences(trx, actor, source, destination);
        await this.assertAuthorized(trx, actor, 'transfer.create', source.branch_id, source.id);
        const locked = await this.resolveLines(
          trx,
          actor.companyId,
          source.id,
          destination.id,
          input.lines,
          true,
        );
        // Keep the snapshot already bound to this idempotency intent. The second
        // validation may not silently replace its conversion or canonical fields.
        if (
          locked.length !== canonical.length ||
          canonical.some((line, index) => {
            const current = locked[index];
            return (
              !current ||
              current.sku_id !== line.sku_id ||
              current.sku_unit_id !== line.sku_unit_id ||
              current.source_stock_location_id !== line.source_stock_location_id ||
              current.destination_stock_location_id !== line.destination_stock_location_id ||
              current.quantity !== line.quantity ||
              !transferQuantitiesEqual(current.requested_qty_base, line.requested_qty_base)
            );
          })
        )
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Transfer line snapshot changed before locking',
            false,
          );
        const id = randomUUID();
        const now = await this.databaseTime(trx);
        const documentNo = `TRF-${now.toISOString().replace(/\D/gu, '').slice(0, 14)}-${id.slice(0, 8).toUpperCase()}`;
        await sql`INSERT INTO stock_transfers(id,company_id,source_branch_id,source_warehouse_id,
        destination_branch_id,destination_warehouse_id,document_no,reason_code_id,notes,
        correlation_id,created_by) VALUES(${id},${actor.companyId},${source.branch_id},${source.id},
        ${destination.branch_id},${destination.id},${documentNo},${input.reason_code_id},
        ${input.notes?.trim() || null},${actor.requestId},${actor.userId})`.execute(trx);
        for (const [index, line] of canonical.entries())
          await sql`INSERT INTO stock_transfer_items(
        id,company_id,stock_transfer_id,line_no,sku_id,sku_unit_id,source_stock_location_id,
        destination_stock_location_id,quantity,requested_qty_base,created_by)
        VALUES(${line.id},${actor.companyId},${id},${index + 1},${line.sku_id},${line.sku_unit_id},
          ${line.source_stock_location_id},${line.destination_stock_location_id},
          ${line.quantity}::numeric(19,4),${line.requested_qty_base}::numeric(19,4),${actor.userId})`.execute(
            trx,
          );
        const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
        await this.record(trx, actor, claim.id, 201, 'created', null, response, null);
        return response;
      })
      .catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Transfer draft references are busy', false);
        throw error;
      });
  }

  async update(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
    input: {
      reason_code_id: string;
      notes?: string | null | undefined;
      lines: TransferCreateInput['lines'];
    },
  ): Promise<TransferView> {
    return this.db
      .transaction()
      .execute(async (trx) => {
        const before = await this.lock(trx, actor.companyId, id);
        await this.assertAuthorized(
          trx,
          actor,
          'transfer.update',
          before.source_branch_id,
          before.source_warehouse_id,
        );
        const claim = await this.claim(trx, actor, key, 'transfer.update', {
          id,
          expected,
          ...input,
        });
        if (claim.replay) return claim.responseJson as TransferView;
        this.assertVersion(before, expected);
        if (!(await this.isEditable(trx, before)))
          throw new AppError(409, 'STATE_CONFLICT', 'Transfer is not editable');
        await this.lockDraftReferences(
          trx,
          actor,
          { id: before.source_warehouse_id, branch_id: before.source_branch_id },
          { id: before.destination_warehouse_id, branch_id: before.destination_branch_id },
        );
        await this.assertAuthorized(
          trx,
          actor,
          'transfer.update',
          before.source_branch_id,
          before.source_warehouse_id,
        );
        const canonical = await this.resolveLines(
          trx,
          actor.companyId,
          before.source_warehouse_id,
          before.destination_warehouse_id,
          input.lines,
          true,
        );
        await sql`DELETE FROM stock_transfer_items WHERE company_id=${actor.companyId} AND stock_transfer_id=${id}`.execute(
          trx,
        );
        for (const [index, line] of canonical.entries())
          await sql`INSERT INTO stock_transfer_items(id,company_id,stock_transfer_id,line_no,sku_id,sku_unit_id,source_stock_location_id,destination_stock_location_id,quantity,requested_qty_base,created_by)
        VALUES(${line.id},${actor.companyId},${id},${index + 1},${line.sku_id},${line.sku_unit_id},${line.source_stock_location_id},${line.destination_stock_location_id},${line.quantity}::numeric(19,4),${line.requested_qty_base}::numeric(19,4),${actor.userId})`.execute(
            trx,
          );
        await sql`UPDATE stock_transfers SET reason_code_id=${input.reason_code_id},notes=${input.notes?.trim() || null},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
        await this.record(
          trx,
          actor,
          claim.id,
          200,
          'updated',
          this.header(before),
          response,
          null,
        );
        return response;
      })
      .catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Transfer draft references are busy', false);
        throw error;
      });
  }

  async request(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
  ): Promise<TransferView> {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.lock(trx, actor.companyId, id);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.request',
        before.source_branch_id,
        before.source_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.request', { id, expected });
      if (claim.replay) return claim.responseJson as TransferView;
      this.assertVersion(before, expected);
      const predecessor = await this.assertRequestable(trx, before);
      const lines = await this.lines(trx, actor.companyId, id);
      if (lines.length === 0) throw new AppError(409, 'STATE_CONFLICT', 'Transfer has no lines');
      const approval = await this.approvals.createWithinTransaction(trx, actor, `${key}:approval`, {
        subjectType: STOCK_TRANSFER_SUBJECT_TYPE,
        subjectId: id,
        actionCode: STOCK_TRANSFER_ACTION,
        payloadSchemaVersion: STOCK_TRANSFER_PAYLOAD_SCHEMA_VERSION,
        expectedSubjectVersion: expected,
        supersedesApprovalRequestId: predecessor,
        proposedPayload: {
          transfer_id: id,
          document_no: before.document_no,
          source_warehouse_id: before.source_warehouse_id,
          destination_warehouse_id: before.destination_warehouse_id,
          lines: lines.map((line) => ({
            line_id: line.id,
            sku_id: line.sku_id,
            sku_unit_id: line.sku_unit_id,
            source_stock_location_id: line.source_stock_location_id,
            destination_stock_location_id: line.destination_stock_location_id,
            requested_qty_base: line.requested_qty_base,
          })),
        },
      });
      await sql`UPDATE stock_transfers SET status='REQUESTED',approval_request_id=${approval.id},requested_at=now(),requested_by=${actor.userId},approved_at=NULL,approved_by=NULL,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        trx,
      );
      const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'requested',
        this.header(before),
        response,
        'transfer.requested',
      );
      return response;
    });
  }

  async dispatch(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
    input: DispatchInput,
  ): Promise<TransferView> {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.lockDomain(trx, actor.companyId, id);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.dispatch',
        before.source_branch_id,
        before.source_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.dispatch', {
        id,
        expected,
        ...input,
      });
      if (claim.replay) return claim.responseJson as TransferView;
      this.assertVersion(before, expected);
      if (!['APPROVED', 'PICKING', 'SHIPPED'].includes(before.status))
        throw new AppError(409, 'STATE_CONFLICT', 'Transfer cannot be dispatched');
      const all = await this.lines(trx, actor.companyId, id);
      const byId = new Map(all.map((line) => [line.id, line]));
      const transit = await this.systemLocation(trx, actor, 'IN_TRANSIT');
      const pairs: TransferPostingPair[] = [];
      const eventLines: Array<{ id: string; line: TransferLineRow; qty: string }> = [];
      const occurred = new Date().toISOString();
      for (const item of input.lines) {
        const line = byId.get(item.line_id);
        if (!line)
          throw AppError.validation(
            'lines',
            'INVALID_LINE',
            'Dispatch line does not belong to transfer',
          );
        const check = await sql<{
          ok: boolean;
        }>`SELECT (${item.quantity_base}::numeric(19,4)>0 AND ${item.quantity_base}::numeric(19,4)<=(${line.requested_qty_base}::numeric-${line.shipped_qty_base}::numeric)) AS ok`.execute(
          trx,
        );
        if (!check.rows[0]?.ok)
          throw AppError.validation(
            'quantity_base',
            'RANGE',
            'Dispatch quantity exceeds remaining quantity',
          );
        const eventLineId = randomUUID();
        eventLines.push({ id: eventLineId, line, qty: item.quantity_base });
        const base = await this.baseSkuUnit(trx, actor.companyId, line.sku_id);
        pairs.push({
          outbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_OUT',
            stock_location_id: line.source_stock_location_id,
            sku_id: line.sku_id,
            sku_unit_id: base,
            quantity: item.quantity_base,
            occurred_at: occurred,
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: input.dispatch_id,
            reference_line_id: eventLineId,
            reason_code_id: before.reason_code_id,
            correlation_id: before.correlation_id,
          },
          inbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_IN',
            stock_location_id: transit,
            sku_id: line.sku_id,
            sku_unit_id: base,
            quantity: item.quantity_base,
            occurred_at: occurred,
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: input.dispatch_id,
            reference_line_id: eventLineId,
            reason_code_id: before.reason_code_id,
            correlation_id: before.correlation_id,
          },
        });
      }
      await lockTransferPostingOrganizations(
        trx,
        actor.companyId,
        before,
        pairs.flatMap((pair) => [pair.outbound, pair.inbound]),
      );
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.dispatch',
        before.source_branch_id,
        before.source_warehouse_id,
      );
      for (const item of eventLines) {
        const reservation = await sql<{ remaining: string; sufficient: boolean }>`SELECT
          (quantity_reserved_base-quantity_consumed_base)::text AS remaining,
          quantity_reserved_base-quantity_consumed_base>=${item.qty}::numeric(19,4) AS sufficient
          FROM stock_reservations WHERE company_id=${actor.companyId}
            AND stock_transfer_item_id=${item.line.id} AND status IN('ACTIVE','PARTIAL')
          FOR UPDATE`.execute(trx);
        if (!reservation.rows[0]?.sufficient) {
          throw new AppError(409, 'STATE_CONFLICT', 'Approved transfer reservation is unavailable');
        }
        await sql`UPDATE stock_reservations SET quantity_consumed_base=quantity_consumed_base+${item.qty}::numeric(19,4),status=CASE WHEN quantity_consumed_base+${item.qty}::numeric(19,4)=quantity_reserved_base THEN 'CONSUMED' ELSE 'PARTIAL' END,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND stock_transfer_item_id=${item.line.id}`.execute(
          trx,
        );
        await sql`UPDATE stock_balances SET reserved_qty=reserved_qty-${item.qty}::numeric(19,4),version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND sku_id=${item.line.sku_id} AND stock_location_id=${item.line.source_stock_location_id}`.execute(
          trx,
        );
      }
      const posted = await this.posting.postTransferPairsWithinTransaction(
        trx,
        actor,
        `transfer-dispatch:${input.dispatch_id}`,
        pairs,
      );
      for (const item of eventLines) {
        await sql`UPDATE stock_transfer_items SET shipped_qty_base=shipped_qty_base+${item.qty}::numeric(19,4),updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${item.line.id}`.execute(
          trx,
        );
      }
      const remaining = await sql<{
        count: number;
      }>`SELECT count(*)::int AS count FROM stock_transfer_items WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND shipped_qty_base<requested_qty_base`.execute(
        trx,
      );
      const final = remaining.rows[0]!.count === 0;
      await sql`INSERT INTO transfer_dispatches(id,company_id,stock_transfer_id,dispatch_no,dispatched_at,dispatched_by,inventory_posting_id,is_final) VALUES(${input.dispatch_id},${actor.companyId},${id},${`DSP-${input.dispatch_id.slice(0, 8).toUpperCase()}`},now(),${actor.userId},${posted.posting_id},${final})`.execute(
        trx,
      );
      for (const [index, item] of eventLines.entries())
        await sql`INSERT INTO transfer_dispatch_items(id,company_id,transfer_dispatch_id,stock_transfer_item_id,quantity_base,source_ledger_id,transit_ledger_id) VALUES(${item.id},${actor.companyId},${input.dispatch_id},${item.line.id},${item.qty}::numeric(19,4),${posted.lines[index * 2]!.ledger_id},${posted.lines[index * 2 + 1]!.ledger_id})`.execute(
          trx,
        );
      await sql`UPDATE stock_transfers SET status=${final ? 'IN_TRANSIT' : 'SHIPPED'},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        trx,
      );
      const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'dispatched',
        this.header(before),
        response,
        'transfer.dispatched',
        { dispatch_id: input.dispatch_id, is_final: final },
      );
      return response;
    });
  }

  async receive(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
    input: ReceiptInput,
  ): Promise<TransferView> {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.lockDomain(trx, actor.companyId, id);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.receive',
        before.destination_branch_id,
        before.destination_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.receive', {
        id,
        expected,
        ...input,
      });
      if (claim.replay) return claim.responseJson as TransferView;
      this.assertVersion(before, expected);
      if (!['IN_TRANSIT', 'PARTIAL_RECEIVED'].includes(before.status))
        throw new AppError(409, 'STATE_CONFLICT', 'Transfer is not receivable');
      const all = await this.lines(trx, actor.companyId, id);
      const byId = new Map(all.map((line) => [line.id, line]));
      const transit = await this.systemLocation(trx, actor, 'IN_TRANSIT');
      const quarantine = await this.systemLocation(trx, actor, 'QUARANTINE');
      const pairs: TransferPostingPair[] = [];
      const evidence: Array<{
        id: string;
        line: TransferLineRow;
        accepted: string;
        damaged: string;
        rejected: string;
        shortage: string;
        overage: string;
        ledgerOffset: number;
        physical: string;
      }> = [];
      const occurred = new Date().toISOString();
      for (const item of input.lines) {
        const line = byId.get(item.line_id);
        if (!line)
          throw AppError.validation(
            'lines',
            'INVALID_LINE',
            'Receipt line does not belong to transfer',
          );
        const accepted = item.accepted_qty_base,
          damaged = item.damaged_qty_base ?? '0',
          rejected = item.rejected_qty_base ?? '0',
          shortage = item.shortage_qty_base ?? '0',
          overage = item.overage_qty_base ?? '0';
        const sums = await sql<{
          physical: string;
          accounted: string;
          ok: boolean;
        }>`SELECT (${accepted}::numeric+${damaged}::numeric+${rejected}::numeric)::text AS physical,(${accepted}::numeric+${damaged}::numeric+${rejected}::numeric+${shortage}::numeric)::text AS accounted, (${accepted}::numeric>=0 AND ${damaged}::numeric>=0 AND ${rejected}::numeric>=0 AND ${shortage}::numeric>=0 AND ${overage}::numeric>=0 AND ${accepted}::numeric+${damaged}::numeric+${rejected}::numeric+${shortage}::numeric+${overage}::numeric>0 AND ${accepted}::numeric+${damaged}::numeric+${rejected}::numeric+${shortage}::numeric<=${line.shipped_qty_base}::numeric-${line.accounted_qty_base}::numeric) AS ok`.execute(
          trx,
        );
        if (!sums.rows[0]?.ok)
          throw AppError.validation(
            'lines',
            'RANGE',
            'Receipt quantities exceed unaccounted dispatch',
          );
        const ev = randomUUID(),
          base = await this.baseSkuUnit(trx, actor.companyId, line.sku_id),
          offset = pairs.length;
        const addPair = (qty: string, dest: string) => {
          if (isZeroTransferQuantity(qty)) return;
          const referenceLineId = randomUUID();
          pairs.push({
            outbound: {
              posting_type: 'TRANSFER_RECEIPT',
              movement_type: 'TRANSFER_OUT',
              stock_location_id: transit,
              sku_id: line.sku_id,
              sku_unit_id: base,
              quantity: qty,
              occurred_at: occurred,
              reference_type: 'TRANSFER_RECEIPT',
              reference_id: input.receipt_id,
              reference_line_id: referenceLineId,
              reason_code_id: before.reason_code_id,
              correlation_id: before.correlation_id,
            },
            inbound: {
              posting_type: 'TRANSFER_RECEIPT',
              movement_type: 'TRANSFER_IN',
              stock_location_id: dest,
              sku_id: line.sku_id,
              sku_unit_id: base,
              quantity: qty,
              occurred_at: occurred,
              reference_type: 'TRANSFER_RECEIPT',
              reference_id: input.receipt_id,
              reference_line_id: referenceLineId,
              reason_code_id: before.reason_code_id,
              correlation_id: before.correlation_id,
            },
          });
        };
        addPair(accepted, line.destination_stock_location_id);
        addPair(damaged, quarantine);
        addPair(rejected, quarantine);
        evidence.push({
          id: ev,
          line,
          accepted,
          damaged,
          rejected,
          shortage,
          overage,
          ledgerOffset: offset,
          physical: sums.rows[0].physical,
        });
      }
      // The parent domain lock serializes receipts and approved shortages. Re-read
      // attributed custody after that lock; pooled company transit may also hold
      // stock for unrelated transfers and cannot authorize this receipt.
      const physicalBySku = new Map<string, string>();
      for (const event of evidence)
        physicalBySku.set(
          event.line.sku_id,
          sumTransferQuantities([physicalBySku.get(event.line.sku_id) ?? '0', event.physical]),
        );
      for (const [skuId, physical] of physicalBySku) {
        if (isZeroTransferQuantity(physical)) continue;
        const custody = await sql<{
          sufficient: boolean;
        }>`SELECT remaining>=${physical}::numeric(19,4) AS sufficient
          FROM (${transferTransitQuery(actor.companyId, id)}) transit WHERE sku_id=${skuId}`.execute(
          trx,
        );
        if (!custody.rows[0]?.sufficient)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Receipt exceeds transfer-attributed in-transit stock',
          );
      }
      await lockTransferPostingOrganizations(
        trx,
        actor.companyId,
        before,
        pairs.flatMap((pair) => [pair.outbound, pair.inbound]),
      );
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.receive',
        before.destination_branch_id,
        before.destination_warehouse_id,
      );
      const posted =
        pairs.length > 0
          ? await this.posting.postTransferPairsWithinTransaction(
              trx,
              actor,
              `transfer-receipt:${input.receipt_id}`,
              pairs,
            )
          : null;
      const prospectiveFinal = all.every((line) => {
        const event = evidence.find((item) => item.line.id === line.id);
        const prospectiveAccounted = sumTransferQuantities(
          event
            ? [
                line.accounted_qty_base,
                event.accepted,
                event.damaged,
                event.rejected,
                event.shortage,
              ]
            : [line.accounted_qty_base],
        );
        return transferQuantitiesEqual(prospectiveAccounted, line.requested_qty_base);
      });
      await sql`INSERT INTO transfer_receipts(id,company_id,stock_transfer_id,receipt_no,received_at,received_by,inventory_posting_id,is_final) VALUES(${input.receipt_id},${actor.companyId},${id},${`RCV-${input.receipt_id.slice(0, 8).toUpperCase()}`},now(),${actor.userId},${posted?.posting_id ?? null},${prospectiveFinal})`.execute(
        trx,
      );
      let cursor = 0;
      for (const ev of evidence) {
        const first = posted?.lines[cursor];
        await sql`INSERT INTO transfer_receipt_items(id,company_id,transfer_receipt_id,stock_transfer_item_id,accepted_qty_base,damaged_qty_base,rejected_qty_base,shortage_qty_base,overage_qty_base,destination_stock_location_id,quarantine_stock_location_id,transit_ledger_id,custody_ledger_id) VALUES(${ev.id},${actor.companyId},${input.receipt_id},${ev.line.id},${ev.accepted}::numeric,${ev.damaged}::numeric,${ev.rejected}::numeric,${ev.shortage}::numeric,${ev.overage}::numeric,${ev.line.destination_stock_location_id},${quarantine},${first?.ledger_id ?? null},${posted?.lines[cursor + 1]?.ledger_id ?? null})`.execute(
          trx,
        );
        cursor +=
          [ev.accepted, ev.damaged, ev.rejected].filter(isPositiveTransferQuantity).length * 2;
        const accounted = await sql<{
          v: string;
        }>`SELECT (${ev.accepted}::numeric+${ev.damaged}::numeric+${ev.rejected}::numeric+${ev.shortage}::numeric)::text AS v`.execute(
          trx,
        );
        await sql`UPDATE stock_transfer_items SET received_qty_base=received_qty_base+${ev.physical}::numeric,accounted_qty_base=accounted_qty_base+${accounted.rows[0]!.v}::numeric,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${ev.line.id}`.execute(
          trx,
        );
        for (const [category, qty] of [
          ['SHORT_RECEIPT', ev.shortage],
          ['OVER_RECEIPT', ev.overage],
          ['DAMAGED', ev.damaged],
          ['REJECTED', ev.rejected],
        ] as const) {
          if (isPositiveTransferQuantity(qty)) {
            if (!input.lines.find((x) => x.line_id === ev.line.id)?.reason_code_id)
              throw AppError.validation(
                'reason_code_id',
                'REQUIRED',
                'Discrepancy reason is required',
              );
            await this.insertDiscrepancy(
              trx,
              actor,
              id,
              ev.line.id,
              ev.id,
              randomUUID(),
              category,
              qty,
              input.lines.find((x) => x.line_id === ev.line.id)!.reason_code_id!,
              input.lines.find((x) => x.line_id === ev.line.id)?.notes ?? null,
            );
          }
        }
      }
      const remaining = await sql<{
        count: number;
      }>`SELECT count(*)::int AS count FROM stock_transfer_items WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND accounted_qty_base<requested_qty_base`.execute(
        trx,
      );
      const final = remaining.rows[0]!.count === 0;
      await sql`UPDATE stock_transfers SET status=${final ? 'RECEIVED' : 'PARTIAL_RECEIVED'},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        trx,
      );
      const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'received',
        this.header(before),
        response,
        'transfer.received',
        { receipt_id: input.receipt_id, is_final: final },
      );
      return response;
    });
  }

  async cancel(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
  ): Promise<TransferView> {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.lockDomain(trx, actor.companyId, id);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.cancel',
        before.source_branch_id,
        before.source_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.cancel', { id, expected });
      if (claim.replay) return claim.responseJson as TransferView;
      this.assertVersion(before, expected);
      const dispatched = await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM transfer_dispatches WHERE company_id=${actor.companyId} AND stock_transfer_id=${id}`.execute(
        trx,
      );
      if (
        dispatched.rows[0]!.n > 0 ||
        !['DRAFT', 'APPROVED', 'PICKING', 'REQUESTED'].includes(before.status)
      )
        throw new AppError(409, 'STATE_CONFLICT', 'Transfer cannot be cancelled after dispatch');
      await this.releaseReservations(trx, actor, id);
      await sql`UPDATE stock_transfers SET status='CANCELLED',cancelled_at=now(),cancelled_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        trx,
      );
      const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'cancelled',
        this.header(before),
        response,
        'transfer.cancelled',
      );
      return response;
    });
  }

  async complete(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
  ): Promise<TransferView> {
    return this.db.transaction().execute(async (trx) => {
      const before = await this.lockDomain(trx, actor.companyId, id);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.complete',
        before.source_branch_id,
        before.source_warehouse_id,
      );
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.complete',
        before.destination_branch_id,
        before.destination_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.complete', { id, expected });
      if (claim.replay) return claim.responseJson as TransferView;
      this.assertVersion(before, expected);
      if (before.status !== 'RECEIVED')
        throw new AppError(409, 'STATE_CONFLICT', 'Only a received transfer may complete');
      const blockers = await sql<{
        n: number;
      }>`SELECT (SELECT count(*) FROM stock_transfer_items WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND (shipped_qty_base<>requested_qty_base OR accounted_qty_base<>requested_qty_base))+(SELECT count(*) FROM transfer_discrepancies WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND status<>'RESOLVED')+(SELECT count(*) FROM stock_reservations WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND status IN('ACTIVE','PARTIAL')) AS n`.execute(
        trx,
      );
      if (Number(blockers.rows[0]!.n) > 0)
        throw new AppError(409, 'STATE_CONFLICT', 'Transfer reconciliation is incomplete');
      const custody = await sql<{ nonzero: boolean }>`SELECT EXISTS (
        SELECT 1 FROM (${transferTransitQuery(actor.companyId, id)}) transit WHERE remaining<>0
      ) AS nonzero`.execute(trx);
      if (custody.rows[0]!.nonzero)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Transfer-attributed in-transit stock is not zero',
        );
      await sql`UPDATE stock_transfers SET status='COMPLETED',completed_at=now(),completed_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
        trx,
      );
      const response = await this.hydrate(await this.lock(trx, actor.companyId, id), trx);
      await this.record(
        trx,
        actor,
        claim.id,
        200,
        'completed',
        this.header(before),
        response,
        'transfer.completed',
      );
      return response;
    });
  }

  async discrepancies(actor: ActorContext, transferId: string): Promise<TransferDiscrepancyView[]> {
    const transfer = await this.read(actor.companyId, transferId);
    await this.assertPermission(actor, 'transfer.read');
    await this.assertEitherScope(actor, transfer);
    const rows =
      await sql<TransferDiscrepancyView>`SELECT id,stock_transfer_id,stock_transfer_item_id,transfer_receipt_item_id,category,quantity_base::text,reason_code_id,notes,status,approval_request_id,version_no,created_at::text,resolved_at::text,resolved_by FROM transfer_discrepancies WHERE company_id=${actor.companyId} AND stock_transfer_id=${transferId} ORDER BY created_at,id`.execute(
        this.db,
      );
    return rows.rows;
  }
  async discrepancy(
    actor: ActorContext,
    transferId: string,
    discrepancyId: string,
  ): Promise<TransferDiscrepancyView> {
    const rows = await this.discrepancies(actor, transferId);
    const row = rows.find((item) => item.id === discrepancyId);
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Discrepancy not found');
    return row;
  }
  async raiseDiscrepancy(
    actor: ActorContext,
    key: string,
    transferId: string,
    expected: number,
    input: {
      line_id: string;
      category: string;
      quantity_base: string;
      reason_code_id: string;
      notes?: string | null | undefined;
    },
  ): Promise<TransferDiscrepancyView> {
    return this.db.transaction().execute(async (trx) => {
      const transfer = await this.lockDomain(trx, actor.companyId, transferId);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.discrepancy.resolve',
        transfer.source_branch_id,
        transfer.source_warehouse_id,
      );
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.discrepancy.resolve',
        transfer.destination_branch_id,
        transfer.destination_warehouse_id,
      );
      const claim = await this.claim(trx, actor, key, 'transfer.discrepancy.raise', {
        transferId,
        expected,
        ...input,
      });
      if (claim.replay) return claim.responseJson as TransferDiscrepancyView;
      this.assertVersion(transfer, expected);
      if (!['IN_TRANSIT', 'PARTIAL_RECEIVED', 'RECEIVED'].includes(transfer.status))
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Transfer discrepancy cannot be raised in this state',
        );
      const line = await this.lines(trx, actor.companyId, transferId).then((rows) =>
        rows.find((row) => row.id === input.line_id),
      );
      if (!line) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Transfer line not found');
      const id = randomUUID();
      await this.insertDiscrepancy(
        trx,
        actor,
        transferId,
        line.id,
        null,
        id,
        input.category,
        input.quantity_base,
        input.reason_code_id,
        input.notes ?? null,
      );
      const response =
        await sql<TransferDiscrepancyView>`SELECT id,stock_transfer_id,stock_transfer_item_id,category,quantity_base::text,reason_code_id,notes,status,approval_request_id,version_no,created_at::text FROM transfer_discrepancies WHERE company_id=${actor.companyId} AND id=${id}`
          .execute(trx)
          .then((r) => r.rows[0]!);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: response,
        resourceType: 'transfer_discrepancy',
        resourceId: id,
      });
      return response;
    });
  }
  async requestDiscrepancyResolution(
    actor: ActorContext,
    key: string,
    transferId: string,
    discrepancyId: string,
    expected: number,
    input: { resolution_code: string },
  ): Promise<TransferDiscrepancyView> {
    return this.db.transaction().execute(async (trx) => {
      const transfer = await this.lockDomain(trx, actor.companyId, transferId);
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.discrepancy.resolve',
        transfer.source_branch_id,
        transfer.source_warehouse_id,
      );
      await this.assertAuthorized(
        trx,
        actor,
        'transfer.discrepancy.resolve',
        transfer.destination_branch_id,
        transfer.destination_warehouse_id,
      );
      const discrepancy = await sql<{
        id: string;
        category: string;
        quantity_base: string;
        status: string;
        version_no: number;
        approval_request_id: string | null;
      }>`SELECT id,category,quantity_base::text,status,version_no,approval_request_id FROM transfer_discrepancies WHERE company_id=${actor.companyId} AND stock_transfer_id=${transferId} AND id=${discrepancyId} FOR UPDATE`
        .execute(trx)
        .then((r) => r.rows[0]);
      if (!discrepancy) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Discrepancy not found');
      const claim = await this.claim(trx, actor, key, 'transfer.discrepancy.resolve.request', {
        transferId,
        discrepancyId,
        expected,
        ...input,
      });
      if (claim.replay) return claim.responseJson as TransferDiscrepancyView;
      if (discrepancy.version_no !== expected || discrepancy.status !== 'OPEN')
        throw new AppError(
          409,
          discrepancy.version_no !== expected ? 'VERSION_CONFLICT' : 'STATE_CONFLICT',
          'Discrepancy is not requestable',
        );
      const approval = await this.approvals.createWithinTransaction(trx, actor, `${key}:approval`, {
        subjectType: TRANSFER_DISCREPANCY_SUBJECT_TYPE,
        subjectId: discrepancyId,
        actionCode: TRANSFER_DISCREPANCY_ACTION,
        payloadSchemaVersion: TRANSFER_DISCREPANCY_SCHEMA_VERSION,
        expectedSubjectVersion: expected,
        proposedPayload: {
          discrepancy_id: discrepancyId,
          category: discrepancy.category,
          quantity_base: discrepancy.quantity_base,
          resolution_code: input.resolution_code,
        },
      });
      await sql`UPDATE transfer_discrepancies SET status='PENDING_APPROVAL',approval_request_id=${approval.id},version_no=version_no+1 WHERE company_id=${actor.companyId} AND id=${discrepancyId}`.execute(
        trx,
      );
      const response =
        await sql<TransferDiscrepancyView>`SELECT id,stock_transfer_id,stock_transfer_item_id,transfer_receipt_item_id,category,quantity_base::text,reason_code_id,notes,status,approval_request_id,version_no,created_at::text,resolved_at::text,resolved_by FROM transfer_discrepancies WHERE company_id=${actor.companyId} AND id=${discrepancyId}`
          .execute(trx)
          .then((r) => r.rows[0]!);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: response,
        resourceType: 'transfer_discrepancy',
        resourceId: discrepancyId,
      });
      return response;
    });
  }

  private async resolveLines(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    source: string,
    destination: string,
    input: TransferCreateInput['lines'],
    lockReferences = false,
  ): Promise<CanonicalLine[]> {
    const seen = new Set<string>();
    const rows: CanonicalLine[] = [];
    for (const line of input) {
      const key = `${line.sku_id}:${line.source_stock_location_id}:${line.destination_stock_location_id}`;
      if (seen.has(key))
        throw AppError.validation(
          'lines',
          'DUPLICATE_DIMENSION',
          'Duplicate transfer line dimension',
        );
      seen.add(key);
      const result = await sql<{
        requested_qty_base: string;
      }>`SELECT round(${line.quantity}::numeric*unit.conversion_to_base,4)::text AS requested_qty_base FROM product_skus sku JOIN sku_units unit ON unit.company_id=sku.company_id AND unit.sku_id=sku.id AND unit.id=${line.sku_unit_id} JOIN stock_locations source ON source.company_id=sku.company_id AND source.id=${line.source_stock_location_id} JOIN stock_locations destination ON destination.company_id=sku.company_id AND destination.id=${line.destination_stock_location_id} WHERE sku.company_id=${companyId} AND sku.id=${line.sku_id} AND sku.active=true AND sku.deleted_at IS NULL AND unit.active=true AND unit.deleted_at IS NULL AND unit.effective_from<=now() AND (unit.effective_to IS NULL OR unit.effective_to>now()) AND source.warehouse_id=${source} AND source.location_type='WAREHOUSE' AND source.active=true AND source.deleted_at IS NULL AND destination.warehouse_id=${destination} AND destination.location_type='WAREHOUSE' AND destination.active=true AND destination.deleted_at IS NULL AND ${line.quantity}::numeric>0${lockReferences ? sql` FOR SHARE OF source,destination,unit,sku NOWAIT` : sql``}`.execute(
        trx,
      );
      const value = result.rows[0];
      if (!value)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Transfer line reference was not found');
      rows.push({ id: randomUUID(), ...line, requested_qty_base: value.requested_qty_base });
    }
    return rows;
  }
  private lines(
    trx: Database | Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<TransferLineRow[]> {
    return sql<TransferLineRow>`SELECT id,company_id,stock_transfer_id,line_no,sku_id,sku_unit_id,source_stock_location_id,destination_stock_location_id,quantity::text,requested_qty_base::text,shipped_qty_base::text,received_qty_base::text,accounted_qty_base::text FROM stock_transfer_items WHERE company_id=${companyId} AND stock_transfer_id=${id} ORDER BY line_no`
      .execute(trx)
      .then((r) => r.rows);
  }
  private async hydrate(
    row: TransferRow,
    trx: Database | Transaction<DatabaseSchema> = this.db,
  ): Promise<TransferView> {
    const lines = await this.lines(trx, row.company_id, row.id);
    const approval = row.approval_request_id
      ? await sql<{
          status: ApprovalRequestStatus;
        }>`SELECT status FROM approval_requests WHERE company_id=${row.company_id} AND id=${row.approval_request_id}`
          .execute(trx)
          .then((r) => r.rows[0]?.status ?? null)
      : null;
    return {
      id: row.id,
      company_id: row.company_id,
      document_no: row.document_no,
      source_branch_id: row.source_branch_id,
      source_warehouse_id: row.source_warehouse_id,
      destination_branch_id: row.destination_branch_id,
      destination_warehouse_id: row.destination_warehouse_id,
      reason_code_id: row.reason_code_id,
      notes: row.notes,
      status: row.status,
      approval_status: approval,
      effective_workflow_status:
        row.status === 'REQUESTED' && approval === 'RETURNED' ? 'RETURNED' : row.status,
      approval_request_id: row.approval_request_id,
      version_no: row.version_no,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
      lines: lines.map((line) => ({
        ...line,
        remaining_to_ship_qty_base: subtractTransferQuantities(
          line.requested_qty_base,
          line.shipped_qty_base,
        ),
        remaining_in_transit_qty_base: subtractTransferQuantities(
          line.shipped_qty_base,
          line.received_qty_base,
        ),
      })),
    };
  }
  private read(companyId: string, id: string): Promise<TransferRow> {
    return sql<TransferRow>`SELECT * FROM stock_transfers WHERE company_id=${companyId} AND id=${id}`
      .execute(this.db)
      .then((r) => {
        if (!r.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Transfer not found');
        return r.rows[0];
      });
  }
  private async lock(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<TransferRow> {
    const r =
      await sql<TransferRow>`SELECT * FROM stock_transfers WHERE company_id=${companyId} AND id=${id} FOR UPDATE`.execute(
        trx,
      );
    if (!r.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Transfer not found');
    return r.rows[0];
  }
  private async lockDomain(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    id: string,
  ): Promise<TransferRow> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-transfer:${companyId}:${id}`},0))`.execute(
      trx,
    );
    return this.lock(trx, companyId, id);
  }
  private async lockDraftReferences(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    source: { id: string; branch_id: string },
    destination: { id: string; branch_id: string },
  ): Promise<void> {
    // Draft writes never enter the balance -> warehouse posting protocol. Hold
    // the actor FK before parent rows, and fail fast on a conflicting identity.
    const identity = await sql<{ id: string }>`SELECT id FROM users
      WHERE company_id=${actor.companyId} AND id=${actor.userId} AND active=true
        AND account_status='ACTIVE' AND deleted_at IS NULL FOR KEY SHARE NOWAIT`.execute(trx);
    if (!identity.rows[0])
      throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Actor is no longer active');
    if (source.id === destination.id)
      throw new AppError(409, 'STATE_CONFLICT', 'Transfer endpoints must differ', false);
    const ids = [source.id, destination.id].sort();
    const parents = await sql<{
      id: string;
      branch_id: string;
    }>`SELECT warehouse.id,warehouse.branch_id FROM warehouses warehouse
      JOIN branches branch ON branch.company_id=warehouse.company_id AND branch.id=warehouse.branch_id
      WHERE warehouse.company_id=${actor.companyId} AND warehouse.id IN (${sql.join(ids)})
        AND warehouse.active=true AND warehouse.deleted_at IS NULL AND branch.active=true AND branch.deleted_at IS NULL
      ORDER BY warehouse.id FOR SHARE OF warehouse,branch NOWAIT`.execute(trx);
    if (
      parents.rows.length !== ids.length ||
      ids.some((id) => !parents.rows.some((row) => row.id === id))
    )
      throw new AppError(
        404,
        'RESOURCE_NOT_FOUND',
        'Transfer warehouse references are unavailable',
      );
    for (const expected of [source, destination])
      if (parents.rows.find((row) => row.id === expected.id)!.branch_id !== expected.branch_id)
        throw new AppError(409, 'STATE_CONFLICT', 'Transfer organization binding changed', false);
  }

  private async warehouse(trx: Transaction<DatabaseSchema>, companyId: string, id: string) {
    const r = await sql<{
      id: string;
      branch_id: string;
    }>`SELECT id,branch_id FROM warehouses WHERE company_id=${companyId} AND id=${id} AND active=true AND deleted_at IS NULL`.execute(
      trx,
    );
    if (!r.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Warehouse not found');
    return r.rows[0];
  }
  /**
   * TRF-LOC-01: the company's single system location for goods on the road or set aside. The
   * stock-location API only manages WAREHOUSE rows and no setup path created these, so a store
   * could never receive a transfer. Like DLV-07, the first use creates it once, under the same
   * company lock, with an audit entry. More than one is still refused.
   */
  private async systemLocation(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    type: 'IN_TRANSIT' | 'QUARANTINE',
  ): Promise<string> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-location:${type}:${actor.companyId}`},0))`.execute(
      trx,
    );
    const r = await sql<{
      id: string;
    }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId} AND location_type=${type} AND active=true AND deleted_at IS NULL ORDER BY id`.execute(
      trx,
    );
    if (r.rows.length > 1)
      throw new AppError(409, 'STATE_CONFLICT', `Exactly one active ${type} location is required`);
    if (r.rows[0]) return r.rows[0].id;
    const id = randomUUID();
    const place =
      type === 'IN_TRANSIT'
        ? { code: 'DALAM-PERJALANAN', name: 'Barang dalam perjalanan' }
        : { code: 'KARANTINA', name: 'Barang karantina' };
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,
        sellable,created_by)
      VALUES(${id},${actor.companyId},NULL,NULL,${type},${place.code},${place.name},false,${actor.userId})`.execute(
      trx,
    );
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'stock_location.system_created',
      entityType: 'stock_location',
      entityId: id,
      requestId: actor.requestId,
      before: null,
      after: { location_type: type, code: place.code, reason: 'TRF-LOC-01' },
    });
    return id;
  }
  private async baseSkuUnit(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    skuId: string,
  ): Promise<string> {
    const r = await sql<{
      id: string;
    }>`SELECT unit.id FROM product_skus sku JOIN sku_units unit ON unit.company_id=sku.company_id AND unit.sku_id=sku.id AND unit.unit_id=sku.base_unit_id AND unit.conversion_to_base=1 AND unit.active=true AND unit.deleted_at IS NULL AND unit.effective_from<=now() AND (unit.effective_to IS NULL OR unit.effective_to>now()) WHERE sku.company_id=${companyId} AND sku.id=${skuId}`.execute(
      trx,
    );
    if (!r.rows[0])
      throw new AppError(409, 'STATE_CONFLICT', 'Effective base SKU unit is unavailable');
    return r.rows[0].id;
  }
  private async insertDiscrepancy(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    transferId: string,
    itemId: string,
    receiptItemId: string | null,
    id: string,
    category: string,
    qty: string,
    reason: string,
    notes: string | null,
  ) {
    await sql`INSERT INTO transfer_discrepancies(id,company_id,stock_transfer_id,stock_transfer_item_id,transfer_receipt_item_id,category,quantity_base,reason_code_id,notes,created_by) VALUES(${id},${actor.companyId},${transferId},${itemId},${receiptItemId},${category},${qty}::numeric,${reason},${notes},${actor.userId})`.execute(
      trx,
    );
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'inventory.transfer.discrepancy.raised',
      entityType: 'transfer_discrepancy',
      entityId: id,
      requestId: actor.requestId,
      reasonCodeId: reason,
      after: { discrepancy_id: id, transfer_id: transferId, category, quantity_base: qty },
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'transfer_discrepancy',
      aggregateId: id,
      eventType: 'transfer.discrepancy.raised',
      requestId: actor.requestId,
      payload: { discrepancy_id: id, transfer_id: transferId, category, quantity_base: qty },
    });
  }
  private async releaseReservations(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    id: string,
  ) {
    const rows = await sql<{
      id: string;
      sku_id: string;
      stock_location_id: string;
      remaining: string;
    }>`SELECT id,sku_id,stock_location_id,(quantity_reserved_base-quantity_consumed_base)::text AS remaining FROM stock_reservations WHERE company_id=${actor.companyId} AND stock_transfer_id=${id} AND status IN('ACTIVE','PARTIAL') FOR UPDATE`.execute(
      trx,
    );
    for (const row of rows.rows) {
      await sql`UPDATE stock_balances SET reserved_qty=reserved_qty-${row.remaining}::numeric,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND sku_id=${row.sku_id} AND stock_location_id=${row.stock_location_id}`.execute(
        trx,
      );
      await sql`UPDATE stock_reservations SET status='CANCELLED',released_at=now(),released_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${row.id}`.execute(
        trx,
      );
    }
  }
  private async assertRequestable(
    trx: Transaction<DatabaseSchema>,
    row: TransferRow,
  ): Promise<string | null> {
    if (row.status === 'DRAFT') return null;
    if (row.status === 'REQUESTED' && row.approval_request_id) {
      const s = await sql<{
        status: string;
      }>`SELECT status FROM approval_requests WHERE company_id=${row.company_id} AND id=${row.approval_request_id}`
        .execute(trx)
        .then((r) => r.rows[0]?.status);
      if (s === 'RETURNED' || s === 'REJECTED') return row.approval_request_id;
    }
    throw new AppError(409, 'STATE_CONFLICT', 'Transfer cannot be requested');
  }
  private async isEditable(trx: Transaction<DatabaseSchema>, row: TransferRow): Promise<boolean> {
    if (row.status === 'DRAFT') return true;
    if (row.status === 'REQUESTED' && row.approval_request_id)
      return sql<{
        ok: boolean;
      }>`SELECT status='RETURNED' AS ok FROM approval_requests WHERE company_id=${row.company_id} AND id=${row.approval_request_id}`
        .execute(trx)
        .then((r) => r.rows[0]?.ok ?? false);
    return false;
  }
  private assertVersion(row: TransferRow, expected: number) {
    if (row.version_no !== expected)
      throw new AppError(409, 'VERSION_CONFLICT', 'Transfer version is stale');
  }
  private async assertPermission(actor: ActorContext, permission: string) {
    if (!(await this.access.hasPermission(actor, permission)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
  }
  private async assertEitherScope(actor: ActorContext, row: TransferRow) {
    const scopes = await this.access.scopes(actor);
    if (
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        row.source_branch_id,
        row.source_warehouse_id,
      ) &&
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        row.destination_branch_id,
        row.destination_warehouse_id,
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }
  private async assertAuthorized(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    permission: string,
    branch: string,
    warehouse: string,
  ) {
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    const scopes = await this.access.scopes(actor, trx);
    if (!this.access.isContextAllowed(scopes, actor.companyId, branch, warehouse))
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Warehouse scope is not permitted');
  }
  private claim(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    key: string,
    scope: string,
    payload: unknown,
  ) {
    return this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash: this.idempotency.requestHash(payload),
    });
  }
  private async record(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    code: number,
    action: string,
    before: JsonValue,
    response: TransferView,
    event: string | null,
    extra: Record<string, JsonValue> = {},
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: `inventory.transfer.${action}`,
      entityType: 'stock_transfer',
      entityId: String(response.id),
      requestId: actor.requestId,
      branchId: String(response.source_branch_id),
      reasonCodeId: String(response.reason_code_id),
      ...(before === null ? {} : { before }),
      after: response,
    });
    if (event)
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'stock_transfer',
        aggregateId: String(response.id),
        eventType: event,
        requestId: actor.requestId,
        payload: {
          transfer_id: String(response.id),
          status: String(response.status),
          version_no: Number(response.version_no),
          ...extra,
        },
      });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: code,
      responseJson: response,
      resourceType: 'stock_transfer',
      resourceId: String(response.id),
    });
  }
  private header(row: TransferRow): JsonValue {
    return { id: row.id, status: row.status, version_no: row.version_no };
  }
  private databaseTime(trx: Transaction<DatabaseSchema>): Promise<Date> {
    return sql<{ now: Date }>`SELECT now() AS now`.execute(trx).then((r) => r.rows[0]!.now);
  }
  private encodeCursor(value: { at: string; id: string }) {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  }
  private decodeCursor(value: string): { at: string; id: string } {
    try {
      const x = JSON.parse(Buffer.from(value, 'base64url').toString()) as {
        at?: unknown;
        id?: unknown;
      };
      if (typeof x.at !== 'string' || typeof x.id !== 'string') throw new Error();
      return { at: x.at, id: x.id };
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
