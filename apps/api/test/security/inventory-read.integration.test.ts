import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { InventoryReadService } from '../../src/modules/inventory/inventory-read.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const ids = {
  companyA: '69000000-0000-4000-8000-000000000001',
  companyB: '69000000-0000-4000-8000-000000000002',
  scopedUser: '69000000-0000-4000-8000-000000000003',
  companyUser: '69000000-0000-4000-8000-000000000004',
  deniedUser: '69000000-0000-4000-8000-000000000005',
  companyBUser: '69000000-0000-4000-8000-000000000006',
  branch1: '69000000-0000-4000-8000-000000000007',
  branch2: '69000000-0000-4000-8000-000000000008',
  warehouse1: '69000000-0000-4000-8000-000000000009',
  warehouse2: '69000000-0000-4000-8000-000000000010',
  location1: '69000000-0000-4000-8000-000000000011',
  location2: '69000000-0000-4000-8000-000000000012',
  transit: '69000000-0000-4000-8000-000000000013',
  category: '69000000-0000-4000-8000-000000000014',
  unit: '69000000-0000-4000-8000-000000000015',
  product: '69000000-0000-4000-8000-000000000016',
  sku: '69000000-0000-4000-8000-000000000017',
  skuUnit: '69000000-0000-4000-8000-000000000018',
  role: '69000000-0000-4000-8000-000000000019',
  noReadRole: '69000000-0000-4000-8000-000000000020',
  companyBRole: '69000000-0000-4000-8000-000000000024',
  reason: '69000000-0000-4000-8000-000000000021',
  adjustment: '69000000-0000-4000-8000-000000000022',
  adjustmentLine: '69000000-0000-4000-8000-000000000023',
  opname: '69000000-0000-4000-8000-000000000025',
  opnameLine: '69000000-0000-4000-8000-000000000026',
  transfer: '69000000-0000-4000-8000-000000000027',
  transferLine: '69000000-0000-4000-8000-000000000028',
  negativeLocation: '69000000-0000-4000-8000-000000000029',
  negativePosting: '69000000-0000-4000-8000-000000000030',
  negativeLedger: '69000000-0000-4000-8000-000000000031',
  denyReadRole: '69000000-0000-4000-8000-000000000032',
} as const;

function actor(userId: string, companyId = ids.companyA): ActorContext {
  return {
    userId,
    companyId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };
}

describe('F2-A.6 inventory read and reporting foundation', () => {
  let db: Database;
  let close: () => Promise<void>;
  let reads: InventoryReadService;
  let posting: InventoryPostingService;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const access = new AccessPolicyService(db);
    reads = new InventoryReadService(db, access);
    posting = new InventoryPostingService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.companyA},'READ-A','Read A'),(${ids.companyB},'READ-B','Read B')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,created_by) VALUES
      (${ids.scopedUser},${ids.companyA},'scoped','ACTIVE',${ids.scopedUser}),
      (${ids.companyUser},${ids.companyA},'company','ACTIVE',${ids.companyUser}),
      (${ids.deniedUser},${ids.companyA},'denied','ACTIVE',${ids.deniedUser}),
      (${ids.companyBUser},${ids.companyB},'company-b','ACTIVE',${ids.companyBUser})`.execute(db);
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
      (${ids.branch1},${ids.companyA},'B1','Branch 1','{}',${ids.scopedUser}),
      (${ids.branch2},${ids.companyA},'B2','Branch 2','{}',${ids.scopedUser})`.execute(db);
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
      (${ids.warehouse1},${ids.companyA},${ids.branch1},'W1','Warehouse 1','{}',${ids.scopedUser}),
      (${ids.warehouse2},${ids.companyA},${ids.branch2},'W2','Warehouse 2','{}',${ids.scopedUser})`.execute(
      db,
    );
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES
      (${ids.location1},${ids.companyA},${ids.branch1},${ids.warehouse1},'WAREHOUSE','L1','Location 1',true,${ids.scopedUser}),
      (${ids.location2},${ids.companyA},${ids.branch2},${ids.warehouse2},'WAREHOUSE','L2','Location 2',true,${ids.scopedUser}),
      (${ids.transit},${ids.companyA},NULL,NULL,'IN_TRANSIT','TRANSIT','In Transit',false,${ids.scopedUser}),
      (${ids.negativeLocation},${ids.companyA},NULL,NULL,'DAMAGED','LEGACY-NEG','Legacy Negative Exception',false,${ids.scopedUser})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.companyA},'CAT','Category',${ids.scopedUser})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.unit},${ids.companyA},'PCS','Piece','COUNT',4,${ids.scopedUser})`.execute(db);
    await db.transaction().execute(async (trx) => {
      await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
        (${ids.product},${ids.companyA},'PROD','Product Read',${ids.category},${ids.scopedUser})`.execute(
        trx,
      );
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES
        (${ids.sku},${ids.companyA},${ids.product},'SKU-READ',${ids.unit},${ids.scopedUser})`.execute(
        trx,
      );
      await sql`INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by) VALUES
        (${ids.skuUnit},${ids.companyA},${ids.sku},${ids.unit},1,'2026-01-01Z',${ids.scopedUser})`.execute(
        trx,
      );
    });
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
      (${ids.reason},${ids.companyA},'INVENTORY','READ','Read fixture',${ids.scopedUser})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.role},${ids.companyA},'INVENTORY_READER','Inventory Reader',${ids.scopedUser}),
      (${ids.noReadRole},${ids.companyA},'NO_READ','No Read',${ids.scopedUser}),
      (${ids.denyReadRole},${ids.companyA},'INVENTORY_DENY','Inventory Deny',${ids.scopedUser}),
      (${ids.companyBRole},${ids.companyB},'INVENTORY_READER','Inventory Reader',${ids.companyBUser})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES
      (${ids.companyA},${ids.scopedUser},${ids.role},'2026-01-01Z',${ids.scopedUser}),
      (${ids.companyA},${ids.companyUser},${ids.role},'2026-01-01Z',${ids.companyUser}),
      (${ids.companyA},${ids.deniedUser},${ids.role},'2026-01-01Z',${ids.deniedUser}),
      (${ids.companyA},${ids.deniedUser},${ids.denyReadRole},'2026-01-01Z',${ids.deniedUser}),
      (${ids.companyB},${ids.companyBUser},${ids.companyBRole},'2026-01-01Z',${ids.companyBUser})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.companyA},${ids.role},id,'ALLOW',${ids.scopedUser} FROM permissions
      WHERE code IN('inventory.balance.read','inventory.ledger.read')`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.companyA},${ids.denyReadRole},id,'DENY',${ids.scopedUser} FROM permissions
      WHERE code='inventory.balance.read'`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.companyB},${ids.companyBRole},id,'ALLOW',${ids.companyBUser} FROM permissions
      WHERE code IN('inventory.balance.read','inventory.ledger.read')`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES
      (${ids.companyA},${ids.scopedUser},'WAREHOUSE',${ids.warehouse1},'ALLOW',${ids.scopedUser}),
      (${ids.companyA},${ids.scopedUser},'WAREHOUSE',${ids.warehouse2},'DENY',${ids.scopedUser}),
      (${ids.companyA},${ids.companyUser},'COMPANY',${ids.companyA},'ALLOW',${ids.companyUser}),
      (${ids.companyA},${ids.deniedUser},'COMPANY',${ids.companyA},'ALLOW',${ids.deniedUser}),
      (${ids.companyB},${ids.companyBUser},'COMPANY',${ids.companyB},'ALLOW',${ids.companyBUser})`.execute(
      db,
    );
    const companyActor = actor(ids.companyUser);
    await posting.post(companyActor, 'read-opening-1', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.location1,
      sku_id: ids.sku,
      sku_unit_id: ids.skuUnit,
      quantity: '10.0000',
      occurred_at: '2026-09-01T01:00:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
    await posting.post(companyActor, 'read-opening-2', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.location2,
      sku_id: ids.sku,
      sku_unit_id: ids.skuUnit,
      quantity: '5.2500',
      occurred_at: '2026-09-01T02:00:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
    await db.transaction().execute(async (trx) => {
      const referenceId = randomUUID(),
        referenceLineId = randomUUID();
      await posting.postTransferPairsWithinTransaction(trx, companyActor, 'read-transit', [
        {
          outbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_OUT',
            stock_location_id: ids.location1,
            sku_id: ids.sku,
            sku_unit_id: ids.skuUnit,
            quantity: '2.0000',
            occurred_at: '2026-09-01T03:00:00Z',
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: referenceId,
            reference_line_id: referenceLineId,
          },
          inbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_IN',
            stock_location_id: ids.transit,
            sku_id: ids.sku,
            sku_unit_id: ids.skuUnit,
            quantity: '2.0000',
            occurred_at: '2026-09-01T03:00:00Z',
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: referenceId,
            reference_line_id: referenceLineId,
          },
        },
      ]);
    });
    await sql`INSERT INTO inventory_postings(id,company_id,occurred_at,reference_type,reference_id,
      posting_type,idempotency_key,correlation_id,posted_by,source_system,external_id)
      VALUES(${ids.negativePosting},${ids.companyA},'2026-09-01T00:00:00Z','OPENING_BALANCE',
        ${ids.negativePosting},'OPENING_BALANCE','legacy-negative-read',${randomUUID()},${ids.companyUser},
        'LEGACY_TEST','NEGATIVE-READ-1')`.execute(db);
    await sql`INSERT INTO inventory_ledger(id,company_id,inventory_posting_id,sequence_no,occurred_at,
      created_by,correlation_id,sku_id,stock_location_id,movement_type,qty_delta_base,reference_type,
      reference_id,reference_line_id)
      SELECT ${ids.negativeLedger},${ids.companyA},${ids.negativePosting},1,'2026-09-01T00:00:00Z',
        ${ids.companyUser},posting.correlation_id,${ids.sku},${ids.negativeLocation},'OPENING_BALANCE',-1,
        posting.reference_type,posting.reference_id,${ids.negativeLedger}
      FROM inventory_postings posting WHERE posting.company_id=${ids.companyA} AND posting.id=${ids.negativePosting}`.execute(
      db,
    );
    await sql`INSERT INTO stock_balances(company_id,sku_id,stock_location_id,qty_balance,reserved_qty,
      last_ledger_id,created_by) VALUES(${ids.companyA},${ids.sku},${ids.negativeLocation},-1,0,
        ${ids.negativeLedger},${ids.companyUser})`.execute(db);
    await sql`UPDATE stock_balances SET reserved_qty=3.0000,version_no=version_no+1,
      updated_at=now(),updated_by=${ids.companyUser}
      WHERE company_id=${ids.companyA} AND sku_id=${ids.sku} AND stock_location_id=${ids.location1}`.execute(
      db,
    );
    await sql`INSERT INTO stock_adjustments(id,company_id,branch_id,warehouse_id,document_no,
      adjustment_type,reason_code_id,notes,status,correlation_id,created_by)
      VALUES(${ids.adjustment},${ids.companyA},${ids.branch1},${ids.warehouse1},'ADJ-READ-1',
        'CORRECTION',${ids.reason},'Pending reconciliation evidence','DRAFT',${randomUUID()},${ids.companyUser})`.execute(
      db,
    );
    await sql`INSERT INTO stock_adjustment_items(id,company_id,stock_adjustment_id,line_no,sku_id,
      stock_location_id,sku_unit_id,quantity_delta,qty_delta_base,reason_code_id,created_by)
      VALUES(${ids.adjustmentLine},${ids.companyA},${ids.adjustment},1,${ids.sku},${ids.location1},
        ${ids.skuUnit},1,1,${ids.reason},${ids.companyUser})`.execute(db);
    await sql`INSERT INTO stock_opnames(id,company_id,branch_id,warehouse_id,document_no,reason_code_id,
      status,snapshot_at,started_at,correlation_id,created_by)
      VALUES(${ids.opname},${ids.companyA},${ids.branch1},${ids.warehouse1},'OPN-READ-1',${ids.reason},
        'DRAFT',now(),now(),${randomUUID()},${ids.companyUser})`.execute(db);
    await sql`INSERT INTO stock_opname_items(id,company_id,stock_opname_id,line_no,sku_id,
      stock_location_id,sku_unit_id,system_qty_base,system_balance_version,snapshot_last_ledger_id,created_by)
      SELECT ${ids.opnameLine},${ids.companyA},${ids.opname},1,${ids.sku},${ids.location1},${ids.skuUnit},
        balance.qty_balance,balance.version_no,balance.last_ledger_id,${ids.companyUser}
      FROM stock_balances balance WHERE balance.company_id=${ids.companyA} AND balance.sku_id=${ids.sku}
        AND balance.stock_location_id=${ids.location1}`.execute(db);
    await sql`INSERT INTO stock_transfers(id,company_id,source_branch_id,source_warehouse_id,
      destination_branch_id,destination_warehouse_id,document_no,reason_code_id,status,correlation_id,created_by)
      VALUES(${ids.transfer},${ids.companyA},${ids.branch1},${ids.warehouse1},${ids.branch2},
        ${ids.warehouse2},'TRF-READ-1',${ids.reason},'DRAFT',${randomUUID()},${ids.companyUser})`.execute(
      db,
    );
    await sql`INSERT INTO stock_transfer_items(id,company_id,stock_transfer_id,line_no,sku_id,sku_unit_id,
      source_stock_location_id,destination_stock_location_id,quantity,requested_qty_base,created_by)
      VALUES(${ids.transferLine},${ids.companyA},${ids.transfer},1,${ids.sku},${ids.skuUnit},
        ${ids.location1},${ids.location2},1,1,${ids.companyUser})`.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('reads exact on-hand, reserved, and available quantities within effective warehouse scope', async () => {
    const result = await reads.balances(actor(ids.scopedUser), {
      pageSize: 25,
      includeZero: true,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      warehouse_id: ids.warehouse1,
      sku: 'SKU-READ',
      on_hand: '8.0000',
      reserved: '3.0000',
      available: '5.0000',
      base_unit_code: 'PCS',
    });
    expect(result.dataAsOf).toMatch(/Z$/u);
    const searched = await reads.balances(actor(ids.scopedUser), {
      pageSize: 25,
      q: 'Product Read',
      warehouseId: ids.warehouse1,
      includeZero: true,
    });
    expect(searched.items).toHaveLength(1);
    const deniedWarehouse = await reads.balances(actor(ids.scopedUser), {
      pageSize: 25,
      warehouseId: ids.warehouse2,
      includeZero: true,
    });
    expect(deniedWarehouse.items).toEqual([]);
  });

  it('returns multi-warehouse and in-transit summary only to company-scoped readers', async () => {
    const result = await reads.summary(actor(ids.companyUser), {
      pageSize: 25,
      includeZero: true,
    });
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ warehouse_id: ids.warehouse1, on_hand: '8.0000' }),
        expect.objectContaining({ warehouse_id: ids.warehouse2, on_hand: '5.2500' }),
        expect.objectContaining({
          warehouse_id: null,
          location_type: 'IN_TRANSIT',
          in_transit: '2.0000',
        }),
      ]),
    );
    const scoped = await reads.summary(actor(ids.scopedUser), {
      pageSize: 25,
      includeZero: true,
    });
    expect(scoped.items).toHaveLength(1);
    expect(scoped.items[0]!.warehouse_id).toBe(ids.warehouse1);
    const anomalies = await reads.summary(actor(ids.companyUser), {
      pageSize: 25,
      includeZero: true,
      anomalyOnly: true,
    });
    expect(anomalies.items).toEqual([
      expect.objectContaining({
        location_type: 'DAMAGED',
        on_hand: '-1.0000',
        negative_stock_anomaly: true,
      }),
    ]);
  });

  it('provides deterministic ledger pagination, source filters, and canonical running balances', async () => {
    const first = await reads.ledger(actor(ids.companyUser), { pageSize: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.next).toEqual(expect.any(String));
    const second = await reads.ledger(actor(ids.companyUser), {
      pageSize: 1,
      cursor: first.next!,
    });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    await expect(
      reads.ledger(actor(ids.companyUser), { pageSize: 1, cursor: 'not-a-cursor' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const filtered = await reads.ledger(actor(ids.companyUser), {
      pageSize: 25,
      movementType: 'PURCHASE_RECEIPT',
      warehouseId: ids.warehouse2,
      occurredFrom: '2026-09-01T00:00:00Z',
      occurredTo: '2026-09-02T00:00:00Z',
    });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]).toMatchObject({
      qty_delta_base: '5.2500',
      balance_after_base: '5.2500',
      reference_type: 'PURCHASE_RECEIPT',
    });
  });

  it('renders pending document reconciliation without mutating source evidence', async () => {
    const before = await sql<{ status: string }>`SELECT status FROM stock_adjustments
      WHERE company_id=${ids.companyA} AND id=${ids.adjustment}`.execute(db);
    const result = await reads.reconciliation(actor(ids.companyUser), {
      pageSize: 25,
      sourceType: 'ADJUSTMENT',
      sourceId: ids.adjustment,
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        source_type: 'ADJUSTMENT',
        workflow_status: 'DRAFT',
        reconciliation_status: 'PENDING',
        posting_ids: [],
        posting_count: 0,
        ledger_count: 0,
      }),
    ]);
    const after = await sql<{ status: string }>`SELECT status FROM stock_adjustments
      WHERE company_id=${ids.companyA} AND id=${ids.adjustment}`.execute(db);
    expect(after.rows).toEqual(before.rows);
    const all = await reads.reconciliation(actor(ids.companyUser), { pageSize: 25 });
    expect(new Set(all.items.map((item) => item.source_type))).toEqual(
      new Set(['ADJUSTMENT', 'OPNAME', 'TRANSFER']),
    );
    expect(all.items.every((item) => item.reconciliation_status === 'PENDING')).toBe(true);
  });

  it('fails closed for missing permission and never exposes another company', async () => {
    await expect(reads.balances(actor(ids.deniedUser), { pageSize: 25 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    const otherCompany = await reads.balances(actor(ids.companyBUser, ids.companyB), {
      pageSize: 25,
      includeZero: true,
    });
    expect(otherCompany.items).toEqual([]);
  });
});
