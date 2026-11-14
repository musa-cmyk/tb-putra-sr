import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('SIP-04 PostgreSQL-native weighted-average cost', () => {
  let pool: Pool;
  let db: Database;
  let service: InventoryPostingService;
  const companyId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const warehouseId = randomUUID();
  const categoryId = randomUUID();
  const unitId = randomUUID();
  const productId = randomUUID();
  const skuId = randomUUID();
  const skuUnitId = randomUUID();
  const sourceLocationId = randomUUID();
  const legacyLocationId = randomUUID();
  const spareLocationId = randomUUID();
  const transitLocationId = randomUUID();
  const actor: ActorContext = {
    companyId,
    userId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    }
    pool = createPool(databaseUrl);
    db = createDatabase(pool);
    service = new InventoryPostingService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${companyId},${`SIP4-${companyId.slice(0, 8)}`},'SIP-04 native')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${userId},${companyId},${`sip4-${userId.slice(0, 8)}`},'ACTIVE',true,${userId})`.execute(db);
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
      (${branchId},${companyId},'NATIVE','Native branch','{}',${userId})`.execute(db);
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
      (${warehouseId},${companyId},${branchId},'NATIVE','Native warehouse','{}',${userId})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${categoryId},${companyId},'NATIVE','Native category',${userId})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${unitId},${companyId},'PCS','Piece','COUNT',4,${userId})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
      (${productId},${companyId},'NATIVE','Native product',${categoryId},${userId})`.execute(db);
    await db.transaction().execute(async (transaction) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES (${skuId},${companyId},${productId},'NATIVE-SKU',${unitId},${userId})`.execute(
        transaction,
      );
      await sql`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (${skuUnitId},${companyId},${skuId},${unitId},1,'2026-01-01Z',${userId})`.execute(
        transaction,
      );
    });
    await sql`INSERT INTO stock_locations(
      id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
    ) VALUES
      (${sourceLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','CONCURRENT','Concurrent',true,${userId}),
      (${legacyLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','DUPLICATE','Duplicate',true,${userId}),
      (${spareLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','ROLLBACK','Rollback',true,${userId})`.execute(
      db,
    );
    await sql`INSERT INTO stock_locations(
      id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
    ) VALUES (${transitLocationId},${companyId},NULL,NULL,'IN_TRANSIT','IN-TRANSIT','In Transit',false,${userId})`.execute(
      db,
    );
  });

  afterAll(async () => {
    await db.destroy();
  });

  const post = (
    location: string,
    posting_type: 'PURCHASE_RECEIPT' | 'SALE_ISSUE' | 'OPENING_BALANCE',
    quantity: string,
    unit_cost?: string,
  ) =>
    service.post(actor, `sip4-${randomUUID()}`, {
      posting_type,
      movement_type: posting_type,
      stock_location_id: location,
      sku_id: skuId,
      sku_unit_id: skuUnitId,
      quantity,
      unit_cost,
      occurred_at: '2026-11-14T08:00:00Z',
      reference_type: posting_type === 'OPENING_BALANCE' ? 'MIGRATION' : posting_type,
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
      ...(posting_type === 'OPENING_BALANCE'
        ? { source_system: 'SIP4_NATIVE', external_id: randomUUID() }
        : {}),
    });
  const balance = async (location: string) =>
    (
      await sql<{
        qty: string;
        avg: string | null;
      }>`SELECT qty_balance::text qty,average_cost::text avg
        FROM stock_balances WHERE company_id=${companyId} AND sku_id=${skuId} AND stock_location_id=${location}`.execute(
        db,
      )
    ).rows[0];
  const ledger = async (location: string) =>
    (
      await sql<{ movement: string; qty: string; cost: string | null; value: string | null }>`SELECT
        movement_type movement,qty_delta_base::text qty,unit_cost::text cost,value_delta::text value
        FROM inventory_ledger WHERE company_id=${companyId} AND sku_id=${skuId} AND stock_location_id=${location}
        ORDER BY posted_at,created_at,sequence_no`.execute(db)
    ).rows;

  it('maintains the weighted average on receipts and values issues at that average', async () => {
    await post(sourceLocationId, 'PURCHASE_RECEIPT', '10.0000', '1000.000000');
    expect(await balance(sourceLocationId)).toEqual({ qty: '10.0000', avg: '1000.000000' });
    await post(sourceLocationId, 'PURCHASE_RECEIPT', '30.0000', '2000.000000');
    expect(await balance(sourceLocationId)).toEqual({ qty: '40.0000', avg: '1750.000000' });
    await post(sourceLocationId, 'SALE_ISSUE', '5.0000');
    expect(await balance(sourceLocationId)).toEqual({ qty: '35.0000', avg: '1750.000000' });
    expect((await ledger(sourceLocationId)).at(-1)).toEqual({
      movement: 'SALE_ISSUE',
      qty: '-5.0000',
      cost: '1750.000000',
      value: '-8750.00',
    });
  });

  it('carries the source cost through a transfer pair into the destination', async () => {
    const referenceId = randomUUID();
    const referenceLineId = randomUUID();
    const leg = (movement_type: 'TRANSFER_OUT' | 'TRANSFER_IN', stock_location_id: string) => ({
      posting_type: 'TRANSFER_DISPATCH' as const,
      movement_type,
      stock_location_id,
      sku_id: skuId,
      sku_unit_id: skuUnitId,
      quantity: '4.0000',
      occurred_at: '2026-11-14T09:00:00Z',
      reference_type: 'TRANSFER_DISPATCH',
      reference_id: referenceId,
      reference_line_id: referenceLineId,
    });
    await db.transaction().execute((transaction) =>
      service.postTransferPairsWithinTransaction(transaction, actor, randomUUID(), [
        {
          outbound: leg('TRANSFER_OUT', sourceLocationId) as never,
          inbound: leg('TRANSFER_IN', transitLocationId) as never,
        },
      ]),
    );
    expect(await balance(transitLocationId)).toEqual({ qty: '4.0000', avg: '1750.000000' });
    expect((await ledger(transitLocationId)).at(-1)).toMatchObject({
      cost: '1750.000000',
      value: '7000.00',
    });
    // Ledger value at the source reconciles with quantity × average.
    const source = await sql<{
      value: string;
    }>`SELECT sum(value_delta)::text value FROM inventory_ledger
      WHERE company_id=${companyId} AND sku_id=${skuId} AND stock_location_id=${sourceLocationId}`.execute(
      db,
    );
    expect(source.rows[0]!.value).toBe('54250.00'); // 31 × 1.750
    expect(await balance(sourceLocationId)).toEqual({ qty: '31.0000', avg: '1750.000000' });
  });

  it('keeps an unknown legacy cost unknown instead of guessing it', async () => {
    await post(legacyLocationId, 'OPENING_BALANCE', '3.0000');
    expect(await balance(legacyLocationId)).toEqual({ qty: '3.0000', avg: null });
    await post(legacyLocationId, 'PURCHASE_RECEIPT', '2.0000', '500.000000');
    expect(await balance(legacyLocationId)).toEqual({ qty: '5.0000', avg: null });
    await post(legacyLocationId, 'SALE_ISSUE', '1.0000');
    expect((await ledger(legacyLocationId)).at(-1)).toEqual({
      movement: 'SALE_ISSUE',
      qty: '-1.0000',
      cost: null,
      value: null,
    });
  });
});
