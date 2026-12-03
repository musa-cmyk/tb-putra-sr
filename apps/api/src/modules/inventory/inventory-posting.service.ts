import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  Database,
  DatabaseSchema,
  InventoryMovementType,
  InventoryPostingType,
  JsonValue,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { applyMovementCost, type CostedMovement } from './inventory-costing.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const referenceTypePattern = /^[A-Z][A-Z0-9_]{1,47}$/u;

const postingMovements: Record<InventoryPostingType, readonly InventoryMovementType[]> = {
  OPENING_BALANCE: ['OPENING_BALANCE'],
  STOCK_ADJUSTMENT: ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT'],
  STOCK_OPNAME: ['OPNAME_VARIANCE'],
  TRANSFER_DISPATCH: ['TRANSFER_OUT', 'TRANSFER_IN'],
  TRANSFER_RECEIPT: ['TRANSFER_OUT', 'TRANSFER_IN'],
  TRANSFER_DISCREPANCY: ['TRANSFER_OUT', 'TRANSFER_IN'],
  DELIVERY_DISPATCH: ['TRANSFER_OUT', 'TRANSFER_IN'],
  DELIVERY_RETURN: ['TRANSFER_OUT', 'TRANSFER_IN'],
  PURCHASE_RECEIPT: ['PURCHASE_RECEIPT'],
  PURCHASE_RETURN: ['PURCHASE_RETURN'],
  SALE_ISSUE: ['SALE_ISSUE'],
  SALES_RETURN: ['SALES_RETURN_SELLABLE', 'SALES_RETURN_DAMAGED'],
  WRITE_OFF: ['WRITE_OFF'],
  REVERSAL: ['REVERSAL'],
};

const stockIn = new Set<InventoryMovementType>([
  'ADJUSTMENT_IN',
  'TRANSFER_IN',
  'PURCHASE_RECEIPT',
  'SALES_RETURN_SELLABLE',
  'SALES_RETURN_DAMAGED',
]);
const stockOut = new Set<InventoryMovementType>([
  'ADJUSTMENT_OUT',
  'TRANSFER_OUT',
  'PURCHASE_RETURN',
  'SALE_ISSUE',
  'WRITE_OFF',
]);

interface DecimalParts {
  coefficient: bigint;
  scale: number;
}

interface PostingReferenceRow {
  sku_id: string;
  base_unit_id: string;
  stock_location_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  sku_unit_id: string;
  conversion_to_base: string;
  unit_decimal_scale: number;
}

interface BalanceRow {
  qty_balance: string;
  reserved_qty: string;
  available_qty: string;
  version_no: number;
}

interface DatabaseErrorShape {
  code?: string;
  constraint?: string;
}

export interface InventoryPostingCommand {
  posting_type: InventoryPostingType;
  movement_type: InventoryMovementType;
  stock_location_id: string;
  sku_id: string;
  sku_unit_id?: string | null | undefined;
  quantity: string;
  occurred_at: string;
  reference_type: string;
  reference_id: string;
  reference_line_id?: string | null | undefined;
  reason_code_id?: string | null | undefined;
  unit_cost?: string | null | undefined;
  value_delta?: string | null | undefined;
  reversal_of_id?: string | null | undefined;
  source_system?: string | null | undefined;
  external_id?: string | null | undefined;
  correlation_id?: string | undefined;
}

export interface TransferPostingPair {
  outbound: InventoryPostingCommand & { movement_type: 'TRANSFER_OUT' };
  inbound: InventoryPostingCommand & { movement_type: 'TRANSFER_IN' };
}

interface CanonicalPostingCommand {
  posting_type: InventoryPostingType;
  movement_type: InventoryMovementType;
  stock_location_id: string;
  sku_id: string;
  sku_unit_id: string | null;
  quantity: string;
  occurred_at: string;
  reference_type: string;
  reference_id: string;
  reference_line_id: string | null;
  reason_code_id: string | null;
  unit_cost: string | null;
  value_delta: string | null;
  reversal_of_id: string | null;
  source_system: string | null;
  external_id: string | null;
  correlation_id: string;
}

export interface InventoryPostingResult extends Record<string, JsonValue> {
  posting_id: string;
  ledger_id: string;
  company_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  stock_location_id: string;
  sku_id: string;
  sku_unit_id: string;
  posting_type: InventoryPostingType;
  movement_type: InventoryMovementType;
  reference_type: string;
  reference_id: string;
  reference_line_id: string | null;
  quantity_input: string;
  quantity_base: string;
  balance: {
    on_hand: string;
    reserved: string;
    available: string;
    version_no: number;
  };
  occurred_at: string;
  correlation_id: string;
}

export interface InventoryBatchPostingResult extends Record<string, JsonValue> {
  posting_id: string;
  company_id: string;
  posting_type: InventoryPostingType;
  reference_type: string;
  reference_id: string;
  occurred_at: string;
  correlation_id: string;
  lines: InventoryPostingResult[];
}

export interface WarehouseBalanceResult extends Record<string, JsonValue> {
  company_id: string;
  warehouse_id: string;
  sku_id: string;
  on_hand: string;
  reserved: string;
  available: string;
  locations: Array<{
    stock_location_id: string;
    on_hand: string;
    reserved: string;
    available: string;
    version_no: number;
    updated_at: string;
  }>;
}

const postingReferenceKeys = [
  'sku_id',
  'base_unit_id',
  'stock_location_id',
  'branch_id',
  'warehouse_id',
  'sku_unit_id',
  'conversion_to_base',
  'unit_decimal_scale',
] as const satisfies readonly (keyof PostingReferenceRow)[];

@Injectable()
export class InventoryPostingService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async post(
    actor: ActorContext,
    idempotencyKey: string,
    command: InventoryPostingCommand,
  ): Promise<InventoryPostingResult> {
    try {
      return await this.db
        .transaction()
        .execute((transaction) =>
          this.postWithinTransaction(transaction, actor, idempotencyKey, command),
        );
    } catch (error) {
      throw this.mapDatabaseError(error);
    }
  }

  async postWithinTransaction(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    idempotencyKey: string,
    command: InventoryPostingCommand,
  ): Promise<InventoryPostingResult> {
    if (!idempotencyKey || idempotencyKey.length > 96) {
      throw AppError.validation(
        'Idempotency-Key',
        'INVALID',
        'Inventory Idempotency-Key must contain 1 to 96 characters',
      );
    }
    const canonical = this.canonicalCommand(actor, command);
    const requestHash = this.idempotency.requestHash(canonical);
    await this.assertTrustedActor(transaction, actor);
    const claim = await this.idempotency.claim(transaction, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope: 'inventory.posting.create',
      key: idempotencyKey,
      requestHash,
    });
    if (claim.replay) return claim.responseJson as InventoryPostingResult;

    await sql`SELECT pg_advisory_xact_lock(hashtextextended(
          ${`inventory-balance:${actor.companyId}:${canonical.stock_location_id}:${canonical.sku_id}`},0
    ))`.execute(transaction);

    let references = await this.resolveReferences(transaction, actor.companyId, canonical);
    if (references.warehouse_id) {
      const lockedWarehouseId = references.warehouse_id;
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(
        ${`inventory-warehouse:${actor.companyId}:${lockedWarehouseId}`},0
      ))`.execute(transaction);
      // A warehouse/branch may have changed while this command waited on the barrier.
      const current = await this.resolveReferences(transaction, actor.companyId, canonical);
      if (postingReferenceKeys.some((key) => current[key] !== references[key]))
        throw new AppError(409, 'STATE_CONFLICT', 'Inventory reference binding changed');
      references = current;
      await this.assertMovementNotFrozen(
        transaction,
        actor.companyId,
        lockedWarehouseId,
        canonical,
      );
    }
    await this.assertReason(transaction, actor.companyId, canonical.reason_code_id);
    const quantityBase = this.resolveQuantity(
      canonical.quantity,
      references.conversion_to_base,
      references.unit_decimal_scale,
      canonical.movement_type,
    );
    const postingId = randomUUID();
    const ledgerId = randomUUID();

    await sql`INSERT INTO inventory_postings(
          id,company_id,occurred_at,reference_type,reference_id,posting_type,idempotency_key,
          correlation_id,reversal_of_id,posted_by,source_system,external_id
        ) VALUES (
          ${postingId},${actor.companyId},${canonical.occurred_at},${canonical.reference_type},
          ${canonical.reference_id},${canonical.posting_type},${idempotencyKey},
          ${canonical.correlation_id},${canonical.reversal_of_id},${actor.userId},
          ${canonical.source_system},${canonical.external_id}
    )`.execute(transaction);

    const cost = await this.costMovement(transaction, actor, canonical, quantityBase, null);
    await sql`INSERT INTO inventory_ledger(
          id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,
          sku_id,stock_location_id,movement_type,reason_code_id,qty_delta_base,unit_cost,
          value_delta,reference_type,reference_id,reference_line_id
        ) VALUES (
          ${ledgerId},${actor.companyId},${postingId},1,${canonical.occurred_at},${actor.userId},
          ${canonical.correlation_id},${canonical.sku_id},${canonical.stock_location_id},
          ${canonical.movement_type},${canonical.reason_code_id},${quantityBase}::numeric(19,4),
          ${this.costText(cost.unitCost, 6)}::numeric(19,6),${this.costText(cost.valueDelta, 2)}::numeric(19,2),
          ${canonical.reference_type},${canonical.reference_id},${canonical.reference_line_id}
    )`.execute(transaction);

    const balance = await this.updateBalance(
      transaction,
      actor,
      canonical.sku_id,
      canonical.stock_location_id,
      ledgerId,
      quantityBase,
      canonical.posting_type,
      cost.averageCost,
    );
    const response: InventoryPostingResult = {
      posting_id: postingId,
      ledger_id: ledgerId,
      company_id: actor.companyId,
      branch_id: references.branch_id,
      warehouse_id: references.warehouse_id,
      stock_location_id: canonical.stock_location_id,
      sku_id: canonical.sku_id,
      sku_unit_id: references.sku_unit_id,
      posting_type: canonical.posting_type,
      movement_type: canonical.movement_type,
      reference_type: canonical.reference_type,
      reference_id: canonical.reference_id,
      reference_line_id: canonical.reference_line_id,
      quantity_input: canonical.quantity,
      quantity_base: quantityBase,
      balance: {
        on_hand: balance.qty_balance,
        reserved: balance.reserved_qty,
        available: balance.available_qty,
        version_no: balance.version_no,
      },
      occurred_at: canonical.occurred_at,
      correlation_id: canonical.correlation_id,
    };
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'inventory.posting.created',
      entityType: 'inventory_posting',
      entityId: postingId,
      requestId: actor.requestId,
      branchId: references.branch_id,
      reasonCodeId: canonical.reason_code_id,
      after: response,
    });
    await this.outbox.append(transaction, {
      companyId: actor.companyId,
      aggregateType: 'inventory_posting',
      aggregateId: postingId,
      eventType: 'inventory.posting.created',
      requestId: actor.requestId,
      payload: response,
    });
    await this.idempotency.complete(transaction, {
      id: claim.id,
      actorId: actor.userId,
      responseCode: 201,
      responseJson: response,
      resourceType: 'inventory_posting',
      resourceId: postingId,
    });
    return response;
  }

  async postBatchWithinTransaction(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    idempotencyKey: string,
    commands: readonly InventoryPostingCommand[],
  ): Promise<InventoryBatchPostingResult> {
    if (!idempotencyKey || idempotencyKey.length > 96) {
      throw AppError.validation(
        'Idempotency-Key',
        'INVALID',
        'Inventory Idempotency-Key must contain 1 to 96 characters',
      );
    }
    if (commands.length === 0) {
      throw AppError.validation('lines', 'MIN_ITEMS', 'At least one posting line is required');
    }
    const canonical = commands.map((command) => this.canonicalCommand(actor, command));
    const first = canonical[0]!;
    for (const line of canonical.slice(1)) {
      if (
        line.posting_type !== first.posting_type ||
        line.occurred_at !== first.occurred_at ||
        line.reference_type !== first.reference_type ||
        line.reference_id !== first.reference_id ||
        line.correlation_id !== first.correlation_id ||
        line.reversal_of_id !== first.reversal_of_id ||
        line.source_system !== first.source_system ||
        line.external_id !== first.external_id
      ) {
        throw AppError.validation(
          'lines',
          'INCONSISTENT_POSTING_HEADER',
          'All posting lines must share one canonical posting header',
        );
      }
    }

    await this.assertTrustedActor(transaction, actor);
    const claim = await this.idempotency.claim(transaction, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope: 'inventory.posting.batch.create',
      key: idempotencyKey,
      requestHash: this.idempotency.requestHash(canonical),
    });
    if (claim.replay) return claim.responseJson as InventoryBatchPostingResult;

    const lockKeys = [
      ...new Set(
        canonical.map(
          (line) => `inventory-balance:${actor.companyId}:${line.stock_location_id}:${line.sku_id}`,
        ),
      ),
    ].sort();
    for (const lockKey of lockKeys) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))`.execute(transaction);
    }

    const resolved: Array<{
      command: CanonicalPostingCommand;
      references: PostingReferenceRow;
      quantityBase: string;
    }> = [];
    for (const command of canonical) {
      const references = await this.resolveReferences(transaction, actor.companyId, command);
      await this.assertReason(transaction, actor.companyId, command.reason_code_id);
      resolved.push({
        command,
        references,
        quantityBase: this.resolveQuantity(
          command.quantity,
          references.conversion_to_base,
          references.unit_decimal_scale,
          command.movement_type,
        ),
      });
    }

    const warehouses = [
      ...new Set(
        resolved.flatMap((item) =>
          item.references.warehouse_id === null ? [] : [item.references.warehouse_id],
        ),
      ),
    ].sort();
    for (const warehouseId of warehouses) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(
        ${`inventory-warehouse:${actor.companyId}:${warehouseId}`},0
      ))`.execute(transaction);
    }
    for (const item of resolved) {
      const current = await this.resolveReferences(transaction, actor.companyId, item.command);
      if (postingReferenceKeys.some((key) => current[key] !== item.references[key]))
        throw new AppError(409, 'STATE_CONFLICT', 'Inventory reference binding changed');
      item.references = current;
      if (item.references.warehouse_id) {
        await this.assertMovementNotFrozen(
          transaction,
          actor.companyId,
          item.references.warehouse_id,
          item.command,
        );
      }
    }

    const postingId = randomUUID();
    await sql`INSERT INTO inventory_postings(
      id,company_id,occurred_at,reference_type,reference_id,posting_type,idempotency_key,
      correlation_id,reversal_of_id,posted_by,source_system,external_id
    ) VALUES (
      ${postingId},${actor.companyId},${first.occurred_at},${first.reference_type},
      ${first.reference_id},${first.posting_type},${idempotencyKey},${first.correlation_id},
      ${first.reversal_of_id},${actor.userId},${first.source_system},${first.external_id}
    )`.execute(transaction);

    const lines: InventoryPostingResult[] = [];
    // A transfer's inbound leg carries the cost its outbound leg left the source with.
    const transferCost = new Map<string, bigint | null>();
    const transferKey = (command: CanonicalPostingCommand) =>
      `${command.sku_id}:${command.reference_line_id ?? ''}`;
    for (const [index, item] of resolved.entries()) {
      const ledgerId = randomUUID();
      const { command, references, quantityBase } = item;
      const carried =
        command.movement_type === 'TRANSFER_IN' && command.unit_cost === null
          ? (transferCost.get(transferKey(command)) ?? null)
          : null;
      const cost = await this.costMovement(transaction, actor, command, quantityBase, carried);
      if (command.movement_type === 'TRANSFER_OUT')
        transferCost.set(transferKey(command), cost.unitCost);
      await sql`INSERT INTO inventory_ledger(
        id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,
        sku_id,stock_location_id,movement_type,reason_code_id,qty_delta_base,unit_cost,
        value_delta,reference_type,reference_id,reference_line_id
      ) VALUES (
        ${ledgerId},${actor.companyId},${postingId},${index + 1},${command.occurred_at},
        ${actor.userId},${command.correlation_id},${command.sku_id},${command.stock_location_id},
        ${command.movement_type},${command.reason_code_id},${quantityBase}::numeric(19,4),
        ${this.costText(cost.unitCost, 6)}::numeric(19,6),${this.costText(cost.valueDelta, 2)}::numeric(19,2),
        ${command.reference_type},${command.reference_id},${command.reference_line_id}
      )`.execute(transaction);
      const balance = await this.updateBalance(
        transaction,
        actor,
        command.sku_id,
        command.stock_location_id,
        ledgerId,
        quantityBase,
        command.posting_type,
        cost.averageCost,
      );
      lines.push({
        posting_id: postingId,
        ledger_id: ledgerId,
        company_id: actor.companyId,
        branch_id: references.branch_id,
        warehouse_id: references.warehouse_id,
        stock_location_id: command.stock_location_id,
        sku_id: command.sku_id,
        sku_unit_id: references.sku_unit_id,
        posting_type: command.posting_type,
        movement_type: command.movement_type,
        reference_type: command.reference_type,
        reference_id: command.reference_id,
        reference_line_id: command.reference_line_id,
        quantity_input: command.quantity,
        quantity_base: quantityBase,
        balance: {
          on_hand: balance.qty_balance,
          reserved: balance.reserved_qty,
          available: balance.available_qty,
          version_no: balance.version_no,
        },
        occurred_at: command.occurred_at,
        correlation_id: command.correlation_id,
      });
    }

    const response: InventoryBatchPostingResult = {
      posting_id: postingId,
      company_id: actor.companyId,
      posting_type: first.posting_type,
      reference_type: first.reference_type,
      reference_id: first.reference_id,
      occurred_at: first.occurred_at,
      correlation_id: first.correlation_id,
      lines,
    };
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'inventory.posting.created',
      entityType: 'inventory_posting',
      entityId: postingId,
      requestId: actor.requestId,
      branchId: resolved[0]!.references.branch_id,
      reasonCodeId: first.reason_code_id,
      after: response,
    });
    await this.outbox.append(transaction, {
      companyId: actor.companyId,
      aggregateType: 'inventory_posting',
      aggregateId: postingId,
      eventType: 'inventory.posting.created',
      requestId: actor.requestId,
      payload: response,
    });
    await this.idempotency.complete(transaction, {
      id: claim.id,
      actorId: actor.userId,
      responseCode: 201,
      responseJson: response,
      resourceType: 'inventory_posting',
      resourceId: postingId,
    });
    return response;
  }

  async postTransferPairsWithinTransaction(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    idempotencyKey: string,
    pairs: readonly TransferPostingPair[],
  ): Promise<InventoryBatchPostingResult> {
    if (pairs.length === 0) {
      throw AppError.validation('lines', 'MIN_ITEMS', 'At least one transfer pair is required');
    }
    const commands: InventoryPostingCommand[] = [];
    for (const pair of pairs) {
      if (
        pair.outbound.posting_type !== pair.inbound.posting_type ||
        // DLV-07/10: a delivery dispatch moves stock warehouse -> IN_TRANSIT like a transfer, and
        // a delivery return brings the undelivered rest back IN_TRANSIT -> warehouse.
        ![
          'TRANSFER_DISPATCH',
          'TRANSFER_RECEIPT',
          'TRANSFER_DISCREPANCY',
          'DELIVERY_DISPATCH',
          'DELIVERY_RETURN',
        ].includes(pair.outbound.posting_type) ||
        pair.outbound.sku_id !== pair.inbound.sku_id ||
        pair.outbound.reference_id !== pair.inbound.reference_id ||
        pair.outbound.reference_line_id !== pair.inbound.reference_line_id ||
        this.parseDecimal(pair.outbound.quantity, 'quantity').coefficient !==
          this.parseDecimal(pair.inbound.quantity, 'quantity').coefficient ||
        this.parseDecimal(pair.outbound.quantity, 'quantity').scale !==
          this.parseDecimal(pair.inbound.quantity, 'quantity').scale
      ) {
        throw AppError.validation(
          'lines',
          'TRANSFER_PAIR_MISMATCH',
          'Each transfer posting pair must have an exact equal quantity and identity',
        );
      }
      commands.push(pair.outbound, pair.inbound);
    }
    return this.postBatchWithinTransaction(transaction, actor, idempotencyKey, commands);
  }

  async warehouseBalance(
    companyId: string,
    warehouseId: string,
    skuId: string,
  ): Promise<WarehouseBalanceResult> {
    const result = await sql<{
      stock_location_id: string;
      qty_balance: string;
      reserved_qty: string;
      available_qty: string;
      version_no: number;
      updated_at: Date;
    }>`SELECT b.stock_location_id,b.qty_balance::text,b.reserved_qty::text,
      b.available_qty::text,b.version_no,b.updated_at
      FROM stock_balances b
      JOIN stock_locations l ON l.company_id=b.company_id AND l.id=b.stock_location_id
      WHERE b.company_id=${companyId} AND l.warehouse_id=${warehouseId} AND b.sku_id=${skuId}
      ORDER BY b.stock_location_id`.execute(this.db);
    const locations = result.rows.map((row) => ({
      stock_location_id: row.stock_location_id,
      on_hand: row.qty_balance,
      reserved: row.reserved_qty,
      available: row.available_qty,
      version_no: row.version_no,
      updated_at: row.updated_at.toISOString(),
    }));
    return {
      company_id: companyId,
      warehouse_id: warehouseId,
      sku_id: skuId,
      on_hand: this.sumDecimal(
        locations.map((row) => row.on_hand),
        4,
      ),
      reserved: this.sumDecimal(
        locations.map((row) => row.reserved),
        4,
      ),
      available: this.sumDecimal(
        locations.map((row) => row.available),
        4,
      ),
      locations,
    };
  }

  async ledgerHistory(
    companyId: string,
    warehouseId: string,
    skuId: string,
    limit = 100,
  ): Promise<Record<string, JsonValue>[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw AppError.validation('limit', 'OUT_OF_RANGE', 'limit must be between 1 and 100');
    }
    const result = await sql<Record<string, JsonValue>>`SELECT
      ledger.id,ledger.inventory_posting_id,ledger.stock_location_id,ledger.movement_type,
      ledger.qty_delta_base::text AS qty_delta_base,ledger.reference_type,ledger.reference_id,
      ledger.reference_line_id,ledger.occurred_at,ledger.posted_at,ledger.correlation_id
      FROM inventory_ledger ledger
      JOIN stock_locations location ON location.company_id=ledger.company_id
        AND location.id=ledger.stock_location_id
      WHERE ledger.company_id=${companyId} AND location.warehouse_id=${warehouseId}
        AND ledger.sku_id=${skuId}
      ORDER BY ledger.occurred_at DESC,ledger.id DESC LIMIT ${limit}`.execute(this.db);
    return result.rows.map((row) => this.serialize(row));
  }

  async sourceReconciliation(
    companyId: string,
    referenceType: string,
    referenceId: string,
  ): Promise<Record<string, JsonValue>[]> {
    const canonicalType = referenceType.trim().toUpperCase();
    if (!referenceTypePattern.test(canonicalType) || !uuidPattern.test(referenceId)) {
      throw AppError.validation('reference', 'INVALID', 'A valid source reference is required');
    }
    const result = await sql<Record<string, JsonValue>>`SELECT
      posting.id AS posting_id,posting.posting_type,posting.occurred_at,posting.correlation_id,
      posting.source_system,posting.external_id,ledger.id AS ledger_id,ledger.movement_type,
      ledger.sku_id,ledger.stock_location_id,ledger.qty_delta_base::text AS qty_delta_base,
      ledger.reference_line_id
      FROM inventory_postings posting
      JOIN inventory_ledger ledger ON ledger.company_id=posting.company_id
        AND ledger.inventory_posting_id=posting.id
      WHERE posting.company_id=${companyId} AND posting.reference_type=${canonicalType}
        AND posting.reference_id=${referenceId}
      ORDER BY posting.occurred_at,posting.id,ledger.sequence_no`.execute(this.db);
    return result.rows.map((row) => this.serialize(row));
  }

  private canonicalCommand(
    actor: ActorContext,
    command: InventoryPostingCommand,
  ): CanonicalPostingCommand {
    const referenceType = command.reference_type.trim().toUpperCase();
    const occurredAt = new Date(command.occurred_at);
    if (!postingMovements[command.posting_type]?.includes(command.movement_type)) {
      throw AppError.validation(
        'movement_type',
        'INVALID_FOR_POSTING_TYPE',
        'Movement type does not match posting type',
      );
    }
    if (!referenceTypePattern.test(referenceType)) {
      throw AppError.validation('reference_type', 'INVALID', 'Invalid source document type');
    }
    for (const [field, value] of [
      ['stock_location_id', command.stock_location_id],
      ['sku_id', command.sku_id],
      ['reference_id', command.reference_id],
      ...(command.reference_line_id
        ? ([['reference_line_id', command.reference_line_id]] as const)
        : []),
      ...(command.sku_unit_id ? ([['sku_unit_id', command.sku_unit_id]] as const) : []),
      ...(command.reason_code_id ? ([['reason_code_id', command.reason_code_id]] as const) : []),
      ...(command.reversal_of_id ? ([['reversal_of_id', command.reversal_of_id]] as const) : []),
    ] as const) {
      if (!uuidPattern.test(value)) {
        throw AppError.validation(field, 'INVALID_UUID', `${field} must be a UUID`);
      }
    }
    if (Number.isNaN(occurredAt.getTime())) {
      throw AppError.validation('occurred_at', 'INVALID_TIMESTAMP', 'occurred_at is invalid');
    }
    const sourceSystem = command.source_system?.trim().toUpperCase() || null;
    const externalId = command.external_id?.trim() || null;
    if ((sourceSystem === null) !== (externalId === null)) {
      throw AppError.validation(
        'source_system',
        'LINEAGE_PAIR_REQUIRED',
        'source_system and external_id must be supplied together',
      );
    }
    if (command.posting_type === 'OPENING_BALANCE' && !sourceSystem) {
      throw AppError.validation(
        'source_system',
        'OPENING_LINEAGE_REQUIRED',
        'Opening balances require migration source lineage',
      );
    }
    const quantity = this.canonicalVariableDecimal(command.quantity, 4, 'quantity');
    const correlationId = command.correlation_id?.trim() || actor.requestId;
    if (correlationId.length > 96) {
      throw AppError.validation(
        'correlation_id',
        'TOO_LONG',
        'correlation_id must not exceed 96 characters',
      );
    }
    return {
      ...command,
      sku_unit_id: command.sku_unit_id ?? null,
      quantity,
      occurred_at: occurredAt.toISOString(),
      reference_type: referenceType,
      reference_line_id: command.reference_line_id ?? null,
      reason_code_id: command.reason_code_id ?? null,
      unit_cost:
        command.unit_cost === null || command.unit_cost === undefined
          ? null
          : this.canonicalDecimal(command.unit_cost, 6, 'unit_cost', true),
      value_delta:
        command.value_delta === null || command.value_delta === undefined
          ? null
          : this.canonicalDecimal(command.value_delta, 2, 'value_delta', false),
      reversal_of_id: command.reversal_of_id ?? null,
      source_system: sourceSystem,
      external_id: externalId,
      correlation_id: correlationId,
    };
  }

  private async assertTrustedActor(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
  ): Promise<void> {
    const result = await sql<{ valid: boolean }>`SELECT EXISTS(
      SELECT 1 FROM companies company
      JOIN users actor ON actor.company_id=company.id
      WHERE company.id=${actor.companyId} AND company.active=true
        AND actor.id=${actor.userId} AND actor.account_status='ACTIVE' AND actor.active=true
        AND actor.deleted_at IS NULL
    ) AS valid`.execute(transaction);
    if (!result.rows[0]?.valid) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Trusted company context is not active');
    }
  }

  private async resolveReferences(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    command: CanonicalPostingCommand,
  ): Promise<PostingReferenceRow> {
    const result = await sql<PostingReferenceRow>`SELECT
      sku.id AS sku_id,sku.base_unit_id,location.id AS stock_location_id,
      location.branch_id,location.warehouse_id,sku_unit.id AS sku_unit_id,
      sku_unit.conversion_to_base::text,unit.decimal_scale AS unit_decimal_scale
      FROM product_skus sku
      JOIN stock_locations location ON location.company_id=sku.company_id
        AND location.id=${command.stock_location_id}
      JOIN sku_units sku_unit ON sku_unit.company_id=sku.company_id
        AND sku_unit.sku_id=sku.id
        AND sku_unit.id=COALESCE(${command.sku_unit_id}::uuid,(
          SELECT base.id FROM sku_units base
          WHERE base.company_id=sku.company_id AND base.sku_id=sku.id
            AND base.unit_id=sku.base_unit_id AND base.revision_no=1
            AND base.active=true AND base.deleted_at IS NULL
          LIMIT 1
        ))
      JOIN units unit ON unit.company_id=sku_unit.company_id AND unit.id=sku_unit.unit_id
      LEFT JOIN warehouses warehouse ON warehouse.company_id=location.company_id
        AND warehouse.id=location.warehouse_id
      LEFT JOIN branches branch ON branch.company_id=location.company_id
        AND branch.id=location.branch_id
      WHERE sku.company_id=${companyId} AND sku.id=${command.sku_id}
        AND sku.active=true AND sku.deleted_at IS NULL
        AND sku_unit.active=true AND sku_unit.deleted_at IS NULL
        AND sku_unit.effective_from<=${command.occurred_at}
        AND (sku_unit.effective_to IS NULL OR sku_unit.effective_to>${command.occurred_at})
        AND unit.active=true AND unit.deleted_at IS NULL
        AND location.active=true AND location.deleted_at IS NULL
        AND (location.warehouse_id IS NULL OR (warehouse.active=true AND warehouse.deleted_at IS NULL))
        AND (location.branch_id IS NULL OR (branch.active=true AND branch.deleted_at IS NULL))`.execute(
      transaction,
    );
    const row = result.rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Inventory reference not found');
    return row;
  }

  private async assertReason(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    reasonCodeId: string | null,
  ): Promise<void> {
    if (!reasonCodeId) return;
    const result = await sql<{ valid: boolean }>`SELECT EXISTS(
      SELECT 1 FROM reason_codes WHERE company_id=${companyId} AND id=${reasonCodeId}
        AND active=true AND deleted_at IS NULL
    ) AS valid`.execute(transaction);
    if (!result.rows[0]?.valid) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Reason code not found');
    }
  }

  private async assertMovementNotFrozen(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    warehouseId: string,
    command: CanonicalPostingCommand,
  ): Promise<void> {
    const frozen = await sql<{ blocked: boolean }>`SELECT EXISTS(
      SELECT 1 FROM stock_opnames opname
      WHERE opname.company_id=${companyId} AND opname.warehouse_id=${warehouseId}
        AND opname.freeze_movement=true
        AND opname.status IN ('DRAFT','COUNTING','REVIEW','PENDING_APPROVAL','APPROVED')
        AND NOT (${command.reference_type}='STOCK_OPNAME' AND opname.id=${command.reference_id})
    ) AS blocked`.execute(transaction);
    if (frozen.rows[0]?.blocked) {
      throw new AppError(409, 'STATE_CONFLICT', 'Warehouse movement is frozen by stock opname');
    }
  }

  private async updateBalance(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    skuId: string,
    stockLocationId: string,
    ledgerId: string,
    quantityBase: string,
    postingType: InventoryPostingType,
    averageCost: bigint | null,
  ): Promise<BalanceRow> {
    const existing = await sql<BalanceRow>`SELECT qty_balance::text,reserved_qty::text,
      available_qty::text,version_no FROM stock_balances
      WHERE company_id=${actor.companyId} AND sku_id=${skuId}
        AND stock_location_id=${stockLocationId} FOR UPDATE`.execute(transaction);
    const currentQuantity = existing.rows[0]?.qty_balance ?? '0.0000';
    const currentReserved = existing.rows[0]?.reserved_qty ?? '0.0000';
    const proposedQuantity = this.addDecimal(currentQuantity, quantityBase, 4);
    const proposedAvailable = this.addDecimal(proposedQuantity, `-${currentReserved}`, 4);
    if (
      postingType !== 'OPENING_BALANCE' &&
      this.parseDecimal(quantityBase, 'quantity').coefficient < 0n &&
      (this.parseDecimal(proposedQuantity, 'quantity').coefficient < 0n ||
        this.parseDecimal(proposedAvailable, 'quantity').coefficient < 0n)
    ) {
      throw new AppError(
        409,
        'INSUFFICIENT_STOCK',
        'Posting would create or worsen negative stock',
        false,
        [],
        'BR-06.03',
      );
    }
    if (!existing.rows[0]) {
      const inserted = await sql<BalanceRow>`INSERT INTO stock_balances(
        company_id,sku_id,stock_location_id,qty_balance,reserved_qty,average_cost,last_ledger_id,
        created_by,updated_by
      ) VALUES (
        ${actor.companyId},${skuId},${stockLocationId},${quantityBase}::numeric(19,4),0,
        ${this.costText(averageCost, 6)}::numeric(19,6),${ledgerId},${actor.userId},${actor.userId}
      ) RETURNING qty_balance::text,reserved_qty::text,available_qty::text,version_no`.execute(
        transaction,
      );
      return inserted.rows[0]!;
    }
    const updated = await sql<BalanceRow>`UPDATE stock_balances SET
      qty_balance=qty_balance+${quantityBase}::numeric(19,4),
      average_cost=${this.costText(averageCost, 6)}::numeric(19,6),last_ledger_id=${ledgerId},
      version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND sku_id=${skuId}
        AND stock_location_id=${stockLocationId}
      RETURNING qty_balance::text,reserved_qty::text,available_qty::text,version_no`.execute(
      transaction,
    );
    return updated.rows[0]!;
  }

  /** SIP-04: values one movement at weighted-average cost before its ledger row is written. */
  private async costMovement(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    command: CanonicalPostingCommand,
    quantityBase: string,
    carriedCost: bigint | null,
  ): Promise<CostedMovement> {
    const row = await sql<{
      qty_balance: string;
      average_cost: string | null;
    }>`SELECT qty_balance::text,average_cost::text FROM stock_balances
      WHERE company_id=${actor.companyId} AND sku_id=${command.sku_id}
        AND stock_location_id=${command.stock_location_id} FOR UPDATE`.execute(transaction);
    const current = row.rows[0];
    const decimal = (value: string | null, scale: number, field: string) =>
      value === null ? null : this.toScale(this.parseDecimal(value, field), scale);
    return applyMovementCost(
      {
        quantity: decimal(current?.qty_balance ?? '0', 4, 'quantity') ?? 0n,
        averageCost: decimal(current?.average_cost ?? null, 6, 'average_cost'),
      },
      this.toScale(this.parseDecimal(quantityBase, 'quantity'), 4),
      decimal(command.unit_cost, 6, 'unit_cost') ?? carriedCost,
      decimal(command.value_delta, 2, 'value_delta'),
    );
  }

  private costText(value: bigint | null, scale: number): string | null {
    return value === null ? null : this.formatExact({ coefficient: value, scale }, scale, 'cost');
  }

  private resolveQuantity(
    quantity: string,
    conversion: string,
    unitScale: number,
    movement: InventoryMovementType,
  ): string {
    const parsed = this.parseDecimal(quantity, 'quantity');
    if (parsed.scale > unitScale) {
      throw AppError.validation(
        'quantity',
        'UNIT_SCALE_EXCEEDED',
        'Quantity exceeds the selected unit decimal scale',
      );
    }
    if (parsed.coefficient === 0n) {
      throw AppError.validation('quantity', 'NON_ZERO_REQUIRED', 'Quantity must be non-zero');
    }
    if ((stockIn.has(movement) || stockOut.has(movement)) && parsed.coefficient < 0n) {
      throw AppError.validation(
        'quantity',
        'POSITIVE_MAGNITUDE_REQUIRED',
        'Directional movements require a positive quantity magnitude',
      );
    }
    const factor = this.parseDecimal(conversion, 'conversion_to_base');
    let coefficient = parsed.coefficient * factor.coefficient;
    if (stockOut.has(movement)) coefficient = -coefficient;
    return this.formatExact({ coefficient, scale: parsed.scale + factor.scale }, 4, 'quantity');
  }

  private canonicalDecimal(
    value: string,
    maxScale: number,
    field: string,
    nonNegative: boolean,
  ): string {
    const parsed = this.parseDecimal(value, field);
    if (parsed.scale > maxScale) {
      throw AppError.validation(field, 'DECIMAL_SCALE_EXCEEDED', `${field} has too many decimals`);
    }
    if (nonNegative && parsed.coefficient < 0n) {
      throw AppError.validation(field, 'NON_NEGATIVE_REQUIRED', `${field} cannot be negative`);
    }
    return this.formatExact(parsed, maxScale, field);
  }

  private canonicalVariableDecimal(value: string, maxScale: number, field: string): string {
    const parsed = this.parseDecimal(value, field);
    if (parsed.scale > maxScale) {
      throw AppError.validation(field, 'DECIMAL_SCALE_EXCEEDED', `${field} has too many decimals`);
    }
    let coefficient = parsed.coefficient;
    let scale = parsed.scale;
    while (scale > 0 && coefficient % 10n === 0n) {
      coefficient /= 10n;
      scale -= 1;
    }
    if (scale === 0) return coefficient.toString();
    const negative = coefficient < 0n;
    const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
    return `${negative ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  }

  private parseDecimal(value: string, field: string): DecimalParts {
    if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value.trim())) {
      throw AppError.validation(
        field,
        'INVALID_DECIMAL',
        `${field} must be an exact decimal string`,
      );
    }
    const normalized = value.trim();
    const negative = normalized.startsWith('-');
    const unsigned = negative ? normalized.slice(1) : normalized;
    const [integer = '0', fraction = ''] = unsigned.split('.');
    return {
      coefficient: BigInt(`${negative ? '-' : ''}${integer}${fraction}`),
      scale: fraction.length,
    };
  }

  private formatExact(value: DecimalParts, scale: number, field: string): string {
    let coefficient = value.coefficient;
    if (value.scale > scale) {
      const divisor = 10n ** BigInt(value.scale - scale);
      if (coefficient % divisor !== 0n) {
        throw AppError.validation(
          field,
          'NON_EXACT_BASE_QUANTITY',
          'Conversion cannot be represented exactly at canonical quantity precision',
        );
      }
      coefficient /= divisor;
    } else if (value.scale < scale) {
      coefficient *= 10n ** BigInt(scale - value.scale);
    }
    const negative = coefficient < 0n;
    const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, '0');
    const integer = digits.slice(0, -scale) || '0';
    if (integer.length > 15) {
      throw AppError.validation(field, 'NUMERIC_OVERFLOW', `${field} exceeds numeric(19,4)`);
    }
    const fraction = digits.slice(-scale);
    return `${negative ? '-' : ''}${integer}.${fraction}`;
  }

  private sumDecimal(values: string[], scale: number): string {
    const coefficient = values.reduce(
      (sum, value) => sum + this.toScale(this.parseDecimal(value, 'quantity'), scale),
      0n,
    );
    return this.formatExact({ coefficient, scale }, scale, 'quantity');
  }

  private addDecimal(left: string, right: string, scale: number): string {
    const coefficient =
      this.toScale(this.parseDecimal(left, 'quantity'), scale) +
      this.toScale(this.parseDecimal(right, 'quantity'), scale);
    return this.formatExact({ coefficient, scale }, scale, 'quantity');
  }

  private toScale(value: DecimalParts, scale: number): bigint {
    if (value.scale === scale) return value.coefficient;
    if (value.scale < scale) return value.coefficient * 10n ** BigInt(scale - value.scale);
    const divisor = 10n ** BigInt(value.scale - scale);
    if (value.coefficient % divisor !== 0n) throw new Error('Unexpected database decimal scale');
    return value.coefficient / divisor;
  }

  private serialize(row: Record<string, JsonValue>): Record<string, JsonValue> {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value instanceof Date ? value.toISOString() : value,
      ]),
    );
  }

  private mapDatabaseError(error: unknown): Error {
    if (error instanceof AppError) return error;
    const databaseError = error as DatabaseErrorShape;
    if (
      databaseError.code === '23505' &&
      ['inventory_ledger_source_movement_uq', 'inventory_postings_external_lineage_uq'].includes(
        databaseError.constraint ?? '',
      )
    ) {
      return new AppError(409, 'STATE_CONFLICT', 'Canonical inventory movement already exists');
    }
    if (
      databaseError.code === '23505' &&
      databaseError.constraint === 'inventory_postings_idempotency_uq'
    ) {
      return new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key already exists');
    }
    return error instanceof Error ? error : new Error('Inventory posting failed');
  }
}
