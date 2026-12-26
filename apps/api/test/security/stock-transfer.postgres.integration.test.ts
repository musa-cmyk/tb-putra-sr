import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database, type JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockTransferApprovalAdapter } from '../../src/modules/inventory/stock-transfer-approval.adapter.js';
import { StockTransferDiscrepancyApprovalAdapter } from '../../src/modules/inventory/stock-transfer-discrepancy-approval.adapter.js';
import {
  StockTransferService,
  type TransferView,
} from '../../src/modules/inventory/stock-transfer.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

interface SkuFixture {
  skuId: string;
  skuUnitId: string;
}

interface RouteFixture {
  sourceBranchId: string;
  sourceWarehouseId: string;
  sourceLocationId: string;
  destinationBranchId: string;
  destinationWarehouseId: string;
  destinationLocationId: string;
}

describe.skipIf(!runNative)('F2-A.5 PostgreSQL-native warehouse transfer evidence', () => {
  let pool: Pool;
  let db: Database;
  let service: StockTransferService;
  let posting: InventoryPostingService;
  let transferAdapter: StockTransferApprovalAdapter;
  let discrepancyAdapter: StockTransferDiscrepancyApprovalAdapter;

  const companyId = randomUUID();
  const userId = randomUUID();
  const sessionId = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const warehouseA = randomUUID();
  const warehouseB = randomUUID();
  const locationA = randomUUID();
  const locationB = randomUUID();
  const transitLocation = randomUUID();
  const quarantineLocation = randomUUID();
  const categoryId = randomUUID();
  const unitId = randomUUID();
  const reasonId = randomUUID();
  const makerRoleId = randomUUID();
  const approverRoleId = randomUUID();
  const transferPolicyA = randomUUID();
  const transferPolicyB = randomUUID();
  const discrepancyPolicyA = randomUUID();
  const discrepancyPolicyB = randomUUID();
  const actor: ActorContext = {
    companyId,
    userId,
    sessionId,
    securityEpoch: 1,
    requestId: randomUUID(),
  };
  const aToB: RouteFixture = {
    sourceBranchId: branchA,
    sourceWarehouseId: warehouseA,
    sourceLocationId: locationA,
    destinationBranchId: branchB,
    destinationWarehouseId: warehouseB,
    destinationLocationId: locationB,
  };
  const bToA: RouteFixture = {
    sourceBranchId: branchB,
    sourceWarehouseId: warehouseB,
    sourceLocationId: locationB,
    destinationBranchId: branchA,
    destinationWarehouseId: warehouseA,
    destinationLocationId: locationA,
  };

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    }
    pool = createPool(databaseUrl);
    db = createDatabase(pool);
    const access = new AccessPolicyService(db);
    const audit = new AuditService();
    const idempotency = new IdempotencyService();
    const outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    const approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    posting = new InventoryPostingService(db, audit, idempotency, outbox);
    transferAdapter = new StockTransferApprovalAdapter(registry, access);
    discrepancyAdapter = new StockTransferDiscrepancyApprovalAdapter(registry, access, posting);
    transferAdapter.onModuleInit();
    discrepancyAdapter.onModuleInit();
    service = new StockTransferService(db, access, approvals, posting, audit, idempotency, outbox);

    await pool.query(`INSERT INTO companies(id,code,name) VALUES ($1,$2,'F2-A.5 Native')`, [
      companyId,
      `T${companyId.slice(0, 7)}`,
    ]);
    await pool.query(
      `INSERT INTO users(id,company_id,username,account_status,active,created_by)
       VALUES ($1,$2,$3,'ACTIVE',true,$1)`,
      [userId, companyId, `transfer-${userId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO user_sessions(
         id,company_id,user_id,client_type,status,auth_time,last_seen_at,idle_expires_at,
         absolute_expires_at,security_epoch,csrf_token_hash,created_by
       ) VALUES ($1,$2,$3,'OPERATIONS_WEB','ACTIVE',now(),now(),now()+interval '1 hour',
         now()+interval '1 day',1,$4,$3)`,
      [sessionId, companyId, userId, 'a'.repeat(64)],
    );
    await pool.query(
      `INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
       ($1,$3,$4,'Warehouse A branch','{}',$5),
       ($2,$3,$6,'Warehouse B branch','{}',$5)`,
      [branchA, branchB, companyId, `A${branchA.slice(0, 7)}`, userId, `B${branchB.slice(0, 7)}`],
    );
    await pool.query(
      `INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
       ($1,$3,$4,$5,'Warehouse A','{}',$7),
       ($2,$3,$6,$8,'Warehouse B','{}',$7)`,
      [
        warehouseA,
        warehouseB,
        companyId,
        branchA,
        `WA${warehouseA.slice(0, 6)}`,
        branchB,
        userId,
        `WB${warehouseB.slice(0, 6)}`,
      ],
    );
    await pool.query(
      `INSERT INTO stock_locations(
         id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
       ) VALUES
       ($1,$5,$6,$7,'WAREHOUSE',$8,'Warehouse A stock',true,$10),
       ($2,$5,$9,$11,'WAREHOUSE',$12,'Warehouse B stock',true,$10),
       ($3,$5,NULL,NULL,'IN_TRANSIT',$13,'Transfer in transit',false,$10),
       ($4,$5,NULL,NULL,'QUARANTINE',$14,'Transfer quarantine',false,$10)`,
      [
        locationA,
        locationB,
        transitLocation,
        quarantineLocation,
        companyId,
        branchA,
        warehouseA,
        `LA${locationA.slice(0, 6)}`,
        branchB,
        userId,
        warehouseB,
        `LB${locationB.slice(0, 6)}`,
        `IT${transitLocation.slice(0, 6)}`,
        `Q${quarantineLocation.slice(0, 6)}`,
      ],
    );
    await pool.query(
      `INSERT INTO categories(id,company_id,code,name,created_by)
       VALUES ($1,$2,$3,'Transfer native category',$4)`,
      [categoryId, companyId, `C${categoryId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
       VALUES ($1,$2,$3,'Piece','COUNT',4,$4)`,
      [unitId, companyId, `U${unitId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
       VALUES ($1,$2,'INVENTORY',$3,'Transfer native reason',$4)`,
      [reasonId, companyId, `R${reasonId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO roles(id,company_id,code,name,created_by) VALUES
       ($1,$3,$4,'Transfer maker',$5),($2,$3,$6,'Transfer approver',$5)`,
      [
        makerRoleId,
        approverRoleId,
        companyId,
        `M${makerRoleId.slice(0, 7)}`,
        userId,
        `A${approverRoleId.slice(0, 7)}`,
      ],
    );
    await pool.query(
      `INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
       VALUES ($1,$2,$3,'2026-01-01Z',$2)`,
      [companyId, userId, makerRoleId],
    );
    await pool.query(
      `INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
       SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code LIKE 'transfer.%' OR code='approval.action.create'`,
      [companyId, makerRoleId, userId],
    );
    await pool.query(
      `INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES
       ($1,$2,'WAREHOUSE',$3,'ALLOW',$2),($1,$2,'WAREHOUSE',$4,'ALLOW',$2)`,
      [companyId, userId, warehouseA, warehouseB],
    );
    for (const [policyId, actionCode, warehouseId] of [
      [transferPolicyA, 'inventory.transfer.approve', warehouseA],
      [transferPolicyB, 'inventory.transfer.approve', warehouseB],
      [discrepancyPolicyA, 'inventory.transfer.discrepancy.resolve', warehouseA],
      [discrepancyPolicyB, 'inventory.transfer.discrepancy.resolve', warehouseB],
    ] as const) {
      await pool.query(
        `INSERT INTO approval_policies(
           id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
         ) VALUES ($1,$2,'inventory',$3,'WAREHOUSE',$4,'{}','2026-01-01Z',$5)`,
        [policyId, companyId, actionCode, warehouseId, userId],
      );
      await pool.query(
        `INSERT INTO approval_policy_steps(
           id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,
           allow_self_approval,created_by
         ) VALUES ($1,$2,$3,1,$4,1,false,$5)`,
        [randomUUID(), companyId, policyId, approverRoleId, userId],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await db.destroy();
  });

  function jsonString(value: JsonValue | undefined): string {
    if (typeof value !== 'string') throw new Error('expected JSON string');
    return value;
  }

  function transferLine(view: TransferView): Record<string, JsonValue> {
    const lines = view.lines;
    if (!Array.isArray(lines) || !lines[0] || typeof lines[0] !== 'object') {
      throw new Error('expected transfer line');
    }
    return lines[0] as Record<string, JsonValue>;
  }

  async function createSku(stockA = '0.0000', stockB = '0.0000'): Promise<SkuFixture> {
    const productId = randomUUID();
    const skuId = randomUUID();
    const skuUnitId = randomUUID();
    await db.transaction().execute(async (trx) => {
      await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by)
        VALUES(${productId},${companyId},${`P${productId.slice(0, 7)}`},${`Product ${productId}`},${categoryId},${userId})`.execute(
        trx,
      );
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES(${skuId},${companyId},${productId},${`SKU-${skuId}`},${unitId},${userId})`.execute(
        trx,
      );
      await sql`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES(${skuUnitId},${companyId},${skuId},${unitId},1,'2026-01-01Z',${userId})`.execute(
        trx,
      );
    });
    for (const [locationId, quantity] of [
      [locationA, stockA],
      [locationB, stockB],
    ] as const) {
      if (quantity === '0.0000') continue;
      await posting.post(actor, `transfer-native-stock:${skuId}:${locationId}`, {
        posting_type: 'PURCHASE_RECEIPT',
        movement_type: 'PURCHASE_RECEIPT',
        stock_location_id: locationId,
        sku_id: skuId,
        sku_unit_id: skuUnitId,
        quantity,
        occurred_at: '2026-09-28T00:00:00Z',
        reference_type: 'PURCHASE_RECEIPT',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
      });
    }
    return { skuId, skuUnitId };
  }

  async function requestTransfer(
    sku: SkuFixture,
    route: RouteFixture,
    quantity: string,
  ): Promise<TransferView> {
    const token = randomUUID();
    const draft = await service.create(actor, `transfer-native-create:${token}`, {
      source_warehouse_id: route.sourceWarehouseId,
      destination_warehouse_id: route.destinationWarehouseId,
      reason_code_id: reasonId,
      lines: [
        {
          sku_id: sku.skuId,
          sku_unit_id: sku.skuUnitId,
          source_stock_location_id: route.sourceLocationId,
          destination_stock_location_id: route.destinationLocationId,
          quantity,
        },
      ],
    });
    return service.request(actor, `transfer-native-request:${token}`, draft.id, draft.version_no);
  }

  async function approveTransfer(view: TransferView): Promise<TransferView> {
    await db.transaction().execute(async (trx) => {
      const approvalId = jsonString(view.approval_request_id);
      const request = await sql<{
        proposed_payload_json: JsonValue;
      }>`SELECT proposed_payload_json FROM approval_requests
         WHERE company_id=${companyId} AND id=${approvalId}`.execute(trx);
      const subject = await transferAdapter.readSubject(trx, {
        actor,
        subjectId: view.id,
        actionCode: 'inventory.transfer.approve',
      });
      if (!subject) throw new Error('transfer subject not found');
      const context = {
        transaction: trx,
        actor,
        actionCode: 'inventory.transfer.approve',
        subjectId: view.id,
        subject,
      };
      await transferAdapter.acquireSubjectLock(context);
      await transferAdapter.activateApprovedProposal(
        context,
        request.rows[0]!.proposed_payload_json,
        1,
      );
      await sql`UPDATE approval_requests SET status='APPROVED',decision_at=now(),
        current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${userId}
        WHERE company_id=${companyId} AND id=${approvalId}`.execute(trx);
    });
    return service.detail(actor, view.id);
  }

  async function createApprovedTransfer(
    sku: SkuFixture,
    route: RouteFixture,
    quantity: string,
  ): Promise<TransferView> {
    return approveTransfer(await requestTransfer(sku, route, quantity));
  }

  async function dispatchAll(view: TransferView, key = randomUUID()): Promise<TransferView> {
    const line = transferLine(view);
    return service.dispatch(actor, key, view.id, view.version_no, {
      dispatch_id: randomUUID(),
      lines: [
        {
          line_id: jsonString(line.id),
          quantity_base: jsonString(line.remaining_to_ship_qty_base),
        },
      ],
    });
  }

  async function receiveAll(view: TransferView, key = randomUUID()): Promise<TransferView> {
    const line = transferLine(view);
    return service.receive(actor, key, view.id, view.version_no, {
      receipt_id: randomUUID(),
      lines: [
        {
          line_id: jsonString(line.id),
          accepted_qty_base: jsonString(line.remaining_in_transit_qty_base),
        },
      ],
    });
  }

  async function approveDiscrepancy(discrepancyId: string, approvalId: string): Promise<void> {
    await db.transaction().execute(async (trx) => {
      const request = await sql<{
        proposed_payload_json: JsonValue;
      }>`SELECT proposed_payload_json FROM approval_requests
         WHERE company_id=${companyId} AND id=${approvalId}`.execute(trx);
      const subject = await discrepancyAdapter.readSubject(trx, {
        actor,
        subjectId: discrepancyId,
        actionCode: 'inventory.transfer.discrepancy.resolve',
      });
      if (!subject) throw new Error('discrepancy subject not found');
      const context = {
        transaction: trx,
        actor,
        actionCode: 'inventory.transfer.discrepancy.resolve',
        subjectId: discrepancyId,
        subject,
      };
      await discrepancyAdapter.acquireSubjectLock(context);
      await discrepancyAdapter.activateApprovedProposal(
        context,
        request.rows[0]!.proposed_payload_json,
        1,
      );
      await sql`UPDATE approval_requests SET status='APPROVED',decision_at=now(),
        current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${userId}
        WHERE company_id=${companyId} AND id=${approvalId}`.execute(trx);
    });
  }

  it('serializes concurrent dispatch of one transfer to exactly one valid effect', async () => {
    const sku = await createSku('5.0000');
    const approved = await createApprovedTransfer(sku, aToB, '5.0000');
    const lineId = jsonString(transferLine(approved).id);
    const settled = await Promise.allSettled([
      service.dispatch(actor, randomUUID(), approved.id, approved.version_no, {
        dispatch_id: randomUUID(),
        lines: [{ line_id: lineId, quantity_base: '5.0000' }],
      }),
      service.dispatch(actor, randomUUID(), approved.id, approved.version_no, {
        dispatch_id: randomUUID(),
        lines: [{ line_id: lineId, quantity_base: '5.0000' }],
      }),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    const evidence = await pool.query<{
      dispatches: number;
      ledger: number;
      consumed: string;
      status: string;
    }>(
      `SELECT
       (SELECT count(*)::int FROM transfer_dispatches WHERE company_id=$1 AND stock_transfer_id=$2) AS dispatches,
       (SELECT count(*)::int FROM inventory_ledger ledger JOIN transfer_dispatches dispatch
          ON dispatch.company_id=ledger.company_id AND dispatch.inventory_posting_id=ledger.inventory_posting_id
          WHERE dispatch.company_id=$1 AND dispatch.stock_transfer_id=$2) AS ledger,
       (SELECT quantity_consumed_base::text FROM stock_reservations
          WHERE company_id=$1 AND stock_transfer_id=$2) AS consumed,
       (SELECT status FROM stock_transfers WHERE company_id=$1 AND id=$2) AS status`,
      [companyId, approved.id],
    );
    expect(evidence.rows[0]).toEqual({
      dispatches: 1,
      ledger: 2,
      consumed: '5.0000',
      status: 'IN_TRANSIT',
    });
  });

  it('serializes concurrent receipt of one transfer without duplicate receipt or ledger effect', async () => {
    const sku = await createSku('4.0000');
    const dispatched = await dispatchAll(await createApprovedTransfer(sku, aToB, '4.0000'));
    const lineId = jsonString(transferLine(dispatched).id);
    const settled = await Promise.allSettled([
      service.receive(actor, randomUUID(), dispatched.id, dispatched.version_no, {
        receipt_id: randomUUID(),
        lines: [{ line_id: lineId, accepted_qty_base: '4.0000' }],
      }),
      service.receive(actor, randomUUID(), dispatched.id, dispatched.version_no, {
        receipt_id: randomUUID(),
        lines: [{ line_id: lineId, accepted_qty_base: '4.0000' }],
      }),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    const evidence = await pool.query<{ receipts: number; ledger: number; destination: string }>(
      `SELECT
       (SELECT count(*)::int FROM transfer_receipts WHERE company_id=$1 AND stock_transfer_id=$2) AS receipts,
       (SELECT count(*)::int FROM inventory_ledger ledger JOIN transfer_receipts receipt
          ON receipt.company_id=ledger.company_id AND receipt.inventory_posting_id=ledger.inventory_posting_id
          WHERE receipt.company_id=$1 AND receipt.stock_transfer_id=$2) AS ledger,
       (SELECT qty_balance::text FROM stock_balances
          WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS destination`,
      [companyId, dispatched.id, sku.skuId, locationB],
    );
    expect(evidence.rows[0]).toEqual({ receipts: 1, ledger: 2, destination: '4.0000' });
  });

  it('serializes two transfer approvals competing for the same source stock', async () => {
    const sku = await createSku('10.0000');
    const first = await requestTransfer(sku, aToB, '6.0000');
    const second = await requestTransfer(sku, aToB, '6.0000');
    const settled = await Promise.allSettled([approveTransfer(first), approveTransfer(second)]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'STATE_CONFLICT' },
    });
    const evidence = await pool.query<{
      approved: number;
      requested: number;
      reservations: number;
      reserved: string;
      available: string;
    }>(
      `SELECT
       (SELECT count(*)::int FROM stock_transfers WHERE company_id=$1 AND id IN($2,$3) AND status='APPROVED') AS approved,
       (SELECT count(*)::int FROM stock_transfers WHERE company_id=$1 AND id IN($2,$3) AND status='REQUESTED') AS requested,
       (SELECT count(*)::int FROM stock_reservations WHERE company_id=$1 AND stock_transfer_id IN($2,$3)) AS reservations,
       (SELECT reserved_qty::text FROM stock_balances WHERE company_id=$1 AND sku_id=$4 AND stock_location_id=$5) AS reserved,
       (SELECT available_qty::text FROM stock_balances WHERE company_id=$1 AND sku_id=$4 AND stock_location_id=$5) AS available`,
      [companyId, first.id, second.id, sku.skuId, locationA],
    );
    expect(evidence.rows[0]).toEqual({
      approved: 1,
      requested: 1,
      reservations: 1,
      reserved: '6.0000',
      available: '4.0000',
    });
  });

  it('dispatches opposite-direction transfers without deadlock using deterministic balance locks', async () => {
    const sku = await createSku('3.0000', '3.0000');
    const [forward, reverse] = await Promise.all([
      createApprovedTransfer(sku, aToB, '3.0000'),
      createApprovedTransfer(sku, bToA, '3.0000'),
    ]);
    const settled = await Promise.allSettled([dispatchAll(forward), dispatchAll(reverse)]);
    expect(settled.every((result) => result.status === 'fulfilled')).toBe(true);
    const evidence = await pool.query<{ dispatches: number; ledger: number; net: string }>(
      `SELECT
       (SELECT count(*)::int FROM transfer_dispatches WHERE company_id=$1 AND stock_transfer_id IN($2,$3)) AS dispatches,
       count(*)::int AS ledger,
       COALESCE(sum(ledger.qty_delta_base),0)::text AS net
       FROM inventory_ledger ledger
       JOIN transfer_dispatches dispatch ON dispatch.company_id=ledger.company_id
         AND dispatch.inventory_posting_id=ledger.inventory_posting_id
       WHERE dispatch.company_id=$1 AND dispatch.stock_transfer_id IN($2,$3)`,
      [companyId, forward.id, reverse.id],
    );
    expect(evidence.rows[0]).toEqual({ dispatches: 2, ledger: 4, net: '0.0000' });
  });

  it('writes an exact zero-sum paired dispatch posting', async () => {
    const sku = await createSku('2.7500');
    const dispatched = await dispatchAll(await createApprovedTransfer(sku, aToB, '2.7500'));
    const rows = await pool.query<{ movement_type: string; quantity: string }>(
      `SELECT ledger.movement_type,ledger.qty_delta_base::text AS quantity
       FROM inventory_ledger ledger
       JOIN transfer_dispatches dispatch ON dispatch.company_id=ledger.company_id
         AND dispatch.inventory_posting_id=ledger.inventory_posting_id
       WHERE dispatch.company_id=$1 AND dispatch.stock_transfer_id=$2
       ORDER BY ledger.sequence_no`,
      [companyId, dispatched.id],
    );
    expect(rows.rows).toEqual([
      { movement_type: 'TRANSFER_OUT', quantity: '-2.7500' },
      { movement_type: 'TRANSFER_IN', quantity: '2.7500' },
    ]);
  });

  it('writes an exact zero-sum paired receipt posting', async () => {
    const sku = await createSku('1.2500');
    const received = await receiveAll(
      await dispatchAll(await createApprovedTransfer(sku, aToB, '1.2500')),
    );
    const rows = await pool.query<{ movement_type: string; quantity: string }>(
      `SELECT ledger.movement_type,ledger.qty_delta_base::text AS quantity
       FROM inventory_ledger ledger
       JOIN transfer_receipts receipt ON receipt.company_id=ledger.company_id
         AND receipt.inventory_posting_id=ledger.inventory_posting_id
       WHERE receipt.company_id=$1 AND receipt.stock_transfer_id=$2
       ORDER BY ledger.sequence_no`,
      [companyId, received.id],
    );
    expect(rows.rows).toEqual([
      { movement_type: 'TRANSFER_OUT', quantity: '-1.2500' },
      { movement_type: 'TRANSFER_IN', quantity: '1.2500' },
    ]);
  });

  it('completes only after transfer-attributed in-transit remainder reaches exact zero', async () => {
    const sku = await createSku('7.1250');
    const received = await receiveAll(
      await dispatchAll(await createApprovedTransfer(sku, aToB, '7.1250')),
    );
    const completed = await service.complete(actor, randomUUID(), received.id, received.version_no);
    expect(completed.status).toBe('COMPLETED');
    const evidence = await pool.query<{
      attributed_transit: string;
      transit_balance: string;
      remaining: string;
    }>(
      `WITH attributed_transit AS (
         SELECT item.transit_ledger_id AS ledger_id
         FROM transfer_dispatch_items item
         JOIN transfer_dispatches dispatch ON dispatch.company_id=item.company_id
           AND dispatch.id=item.transfer_dispatch_id
         WHERE dispatch.company_id=$1 AND dispatch.stock_transfer_id=$2
         UNION ALL
         SELECT item.transit_ledger_id
         FROM transfer_receipt_items item
         JOIN transfer_receipts receipt ON receipt.company_id=item.company_id
           AND receipt.id=item.transfer_receipt_id
         WHERE receipt.company_id=$1 AND receipt.stock_transfer_id=$2
       )
       SELECT
       (SELECT COALESCE(sum(ledger.qty_delta_base),0)::text FROM attributed_transit evidence
          JOIN inventory_ledger ledger ON ledger.company_id=$1 AND ledger.id=evidence.ledger_id) AS attributed_transit,
       (SELECT qty_balance::text FROM stock_balances
          WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS transit_balance,
       (SELECT (shipped_qty_base-accounted_qty_base)::text FROM stock_transfer_items
          WHERE company_id=$1 AND stock_transfer_id=$2) AS remaining`,
      [companyId, completed.id, sku.skuId, transitLocation],
    );
    expect(evidence.rows[0]).toEqual({
      attributed_transit: '0.0000',
      transit_balance: '0.0000',
      remaining: '0.0000',
    });
  });

  it('deduplicates identical dispatch and receipt event retries without double posting', async () => {
    const sku = await createSku('6.0000');
    const approved = await createApprovedTransfer(sku, aToB, '6.0000');
    const lineId = jsonString(transferLine(approved).id);
    const dispatchKey = randomUUID();
    const dispatchInput = {
      dispatch_id: randomUUID(),
      lines: [{ line_id: lineId, quantity_base: '6.0000' }],
    };
    const dispatched = await service.dispatch(
      actor,
      dispatchKey,
      approved.id,
      approved.version_no,
      dispatchInput,
    );
    expect(
      await service.dispatch(actor, dispatchKey, approved.id, approved.version_no, dispatchInput),
    ).toEqual(dispatched);
    const receiptKey = randomUUID();
    const receiptInput = {
      receipt_id: randomUUID(),
      lines: [{ line_id: lineId, accepted_qty_base: '6.0000' }],
    };
    const received = await service.receive(
      actor,
      receiptKey,
      dispatched.id,
      dispatched.version_no,
      receiptInput,
    );
    expect(
      await service.receive(actor, receiptKey, dispatched.id, dispatched.version_no, receiptInput),
    ).toEqual(received);
    const evidence = await pool.query<{
      dispatches: number;
      receipts: number;
      postings: number;
      ledger: number;
    }>(
      `SELECT
       (SELECT count(*)::int FROM transfer_dispatches WHERE company_id=$1 AND stock_transfer_id=$2) AS dispatches,
       (SELECT count(*)::int FROM transfer_receipts WHERE company_id=$1 AND stock_transfer_id=$2) AS receipts,
       (SELECT count(*)::int FROM inventory_postings
          WHERE company_id=$1 AND reference_id IN($3,$4)) AS postings,
       (SELECT count(*)::int FROM inventory_ledger
          WHERE company_id=$1 AND reference_id IN($3,$4)) AS ledger`,
      [companyId, received.id, dispatchInput.dispatch_id, receiptInput.receipt_id],
    );
    expect(evidence.rows[0]).toEqual({ dispatches: 1, receipts: 1, postings: 2, ledger: 4 });
  });

  it('posts an approved discrepancy resolution exactly once under concurrent activation', async () => {
    const sku = await createSku('5.0000');
    const dispatched = await dispatchAll(await createApprovedTransfer(sku, aToB, '5.0000'));
    const lineId = jsonString(transferLine(dispatched).id);
    await service.receive(actor, randomUUID(), dispatched.id, dispatched.version_no, {
      receipt_id: randomUUID(),
      lines: [
        {
          line_id: lineId,
          accepted_qty_base: '3.0000',
          shortage_qty_base: '2.0000',
          reason_code_id: reasonId,
        },
      ],
    });
    const discrepancy = (await service.discrepancies(actor, dispatched.id))[0]!;
    const proposed = await service.requestDiscrepancyResolution(
      actor,
      randomUUID(),
      dispatched.id,
      discrepancy.id,
      discrepancy.version_no,
      { resolution_code: 'CONFIRM_SHORTAGE' },
    );
    const approvalId = jsonString(proposed.approval_request_id);
    const settled = await Promise.allSettled([
      approveDiscrepancy(proposed.id, approvalId),
      approveDiscrepancy(proposed.id, approvalId),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'STATE_CONFLICT' },
    });
    const evidence = await pool.query<{
      status: string;
      resolutions: number;
      postings: number;
      ledger: number;
      transit: string;
    }>(
      `SELECT
       (SELECT status FROM transfer_discrepancies WHERE company_id=$1 AND id=$2) AS status,
       (SELECT count(*)::int FROM transfer_discrepancy_resolutions
          WHERE company_id=$1 AND transfer_discrepancy_id=$2) AS resolutions,
       (SELECT count(*)::int FROM inventory_postings
          WHERE company_id=$1 AND reference_type='TRANSFER_DISCREPANCY' AND reference_id=$2) AS postings,
       (SELECT count(*)::int FROM inventory_ledger
          WHERE company_id=$1 AND reference_type='TRANSFER_DISCREPANCY' AND reference_id=$2) AS ledger,
       (SELECT qty_balance::text FROM stock_balances
          WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS transit`,
      [companyId, proposed.id, sku.skuId, transitLocation],
    );
    expect(evidence.rows[0]).toEqual({
      status: 'RESOLVED',
      resolutions: 1,
      postings: 1,
      ledger: 1,
      transit: '0.0000',
    });
  });

  it('TRF-LOC-01: creates the missing system locations once, so a new store can move goods', async () => {
    const systemLocations = async () =>
      (
        await pool.query<{ id: string; location_type: string; sellable: boolean }>(
          `SELECT id,location_type,sellable FROM stock_locations WHERE company_id=$1 AND active
             AND location_type IN ('IN_TRANSIT','QUARANTINE') ORDER BY location_type`,
          [companyId],
        )
      ).rows;
    // A store set up through the app has neither location.
    await pool.query(
      `UPDATE stock_locations SET active=false WHERE company_id=$1 AND id IN ($2,$3)`,
      [companyId, transitLocation, quarantineLocation],
    );
    try {
      expect(await systemLocations()).toEqual([]);
      const skus = [await createSku('4.0000'), await createSku('4.0000')];
      const approved = [
        await createApprovedTransfer(skus[0]!, aToB, '4.0000'),
        await createApprovedTransfer(skus[1]!, aToB, '4.0000'),
      ];
      const sent = await Promise.all(approved.map((view) => dispatchAll(view)));
      const received = await Promise.all(sent.map((view) => receiveAll(view)));
      expect(received.map((view) => view.status)).toEqual(['RECEIVED', 'RECEIVED']);
      const created = await systemLocations();
      expect(created).toMatchObject([
        { location_type: 'IN_TRANSIT', sellable: false },
        { location_type: 'QUARANTINE', sellable: false },
      ]);
      const audits = await pool.query(
        `SELECT 1 FROM audit_logs WHERE company_id=$1 AND action='stock_location.system_created'
           AND entity_id = ANY($2::uuid[])`,
        [companyId, created.map((row) => row.id)],
      );
      expect(audits.rowCount).toBe(2);
    } finally {
      await pool.query(
        `UPDATE stock_locations SET active=(id IN ($2,$3)) WHERE company_id=$1
           AND location_type IN ('IN_TRANSIT','QUARANTINE')`,
        [companyId, transitLocation, quarantineLocation],
      );
    }
  });

  it('rolls back reservation consumption and every paired-posting effect on failure', async () => {
    const sku = await createSku('8.0000');
    const approved = await createApprovedTransfer(sku, aToB, '8.0000');
    const freezeId = randomUUID();
    await pool.query(
      `INSERT INTO stock_opnames(
         id,company_id,branch_id,warehouse_id,document_no,reason_code_id,status,count_mode,
         freeze_movement,snapshot_at,started_at,correlation_id,created_by,updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,'DRAFT','SELECTED',true,now(),now(),$7,$8,$8)`,
      [
        freezeId,
        companyId,
        branchA,
        warehouseA,
        `FREEZE-${freezeId}`,
        reasonId,
        randomUUID(),
        userId,
      ],
    );
    const dispatchKey = randomUUID();
    const dispatchId = randomUUID();
    await expect(
      service.dispatch(actor, dispatchKey, approved.id, approved.version_no, {
        dispatch_id: dispatchId,
        lines: [{ line_id: jsonString(transferLine(approved).id), quantity_base: '8.0000' }],
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const evidence = await pool.query<{
      transfer_status: string;
      reservation_status: string;
      consumed: string;
      reserved: string;
      dispatches: number;
      postings: number;
      ledger: number;
      idempotency: number;
      audits: number;
      outbox: number;
    }>(
      `SELECT
       (SELECT status FROM stock_transfers WHERE company_id=$1 AND id=$2) AS transfer_status,
       (SELECT status FROM stock_reservations WHERE company_id=$1 AND stock_transfer_id=$2) AS reservation_status,
       (SELECT quantity_consumed_base::text FROM stock_reservations
          WHERE company_id=$1 AND stock_transfer_id=$2) AS consumed,
       (SELECT reserved_qty::text FROM stock_balances
          WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS reserved,
       (SELECT count(*)::int FROM transfer_dispatches
          WHERE company_id=$1 AND stock_transfer_id=$2) AS dispatches,
       (SELECT count(*)::int FROM inventory_postings
          WHERE company_id=$1 AND reference_type='TRANSFER_DISPATCH' AND reference_id=$5) AS postings,
       (SELECT count(*)::int FROM inventory_ledger
          WHERE company_id=$1 AND reference_type='TRANSFER_DISPATCH' AND reference_id=$5) AS ledger,
       (SELECT count(*)::int FROM idempotency_keys
          WHERE company_id=$1 AND key_value IN($6,$7)) AS idempotency,
       (SELECT count(*)::int FROM audit_logs
          WHERE company_id=$1 AND entity_type='stock_transfer' AND entity_id=$2
            AND action='inventory.transfer.dispatched') AS audits,
       (SELECT count(*)::int FROM outbox_events
          WHERE company_id=$1 AND aggregate_type='stock_transfer' AND aggregate_id=$2
            AND event_type='transfer.dispatched') AS outbox`,
      [
        companyId,
        approved.id,
        sku.skuId,
        locationA,
        dispatchId,
        dispatchKey,
        `transfer-dispatch:${dispatchId}`,
      ],
    );
    expect(evidence.rows[0]).toEqual({
      transfer_status: 'APPROVED',
      reservation_status: 'ACTIVE',
      consumed: '0.0000',
      reserved: '8.0000',
      dispatches: 0,
      postings: 0,
      ledger: 0,
      idempotency: 0,
      audits: 0,
      outbox: 0,
    });
  });
});
