import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database, type DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

class FailingNativeOutbox extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected native outbox failure'));
  }
}

describe.skipIf(!runNative)('F2-A.2 PostgreSQL-native inventory posting', () => {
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
  const concurrentLocationId = randomUUID();
  const duplicateLocationId = randomUUID();
  const rollbackLocationId = randomUUID();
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
      (${companyId},${`F2A2-${companyId.slice(0, 8)}`},'F2-A.2 native')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${userId},${companyId},${`f2a2-${userId.slice(0, 8)}`},'ACTIVE',true,${userId})`.execute(db);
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
      (${concurrentLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','CONCURRENT','Concurrent',true,${userId}),
      (${duplicateLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','DUPLICATE','Duplicate',true,${userId}),
      (${rollbackLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE','ROLLBACK','Rollback',true,${userId})`.execute(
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

  it('serializes concurrent first-row and subsequent postings with an exact final balance', async () => {
    const quantities = ['1.1111', '2.2222', '3.3333', '4.4444', '5.5555'];
    const results = await Promise.all(
      quantities.map((quantity, index) =>
        service.post(actor, `native-concurrent-${index}`, {
          posting_type: 'PURCHASE_RECEIPT',
          movement_type: 'PURCHASE_RECEIPT',
          stock_location_id: concurrentLocationId,
          sku_id: skuId,
          quantity,
          occurred_at: '2026-09-20T08:00:00Z',
          reference_type: 'PURCHASE_RECEIPT',
          reference_id: randomUUID(),
          reference_line_id: randomUUID(),
        }),
      ),
    );
    expect(results).toHaveLength(5);
    const balance = await sql<{ qty_balance: string; version_no: number }>`SELECT
      qty_balance::text,version_no FROM stock_balances
      WHERE company_id=${companyId} AND sku_id=${skuId}
        AND stock_location_id=${concurrentLocationId}`.execute(db);
    expect(balance.rows[0]).toEqual({ qty_balance: '16.6665', version_no: 5 });
    const evidence = await sql<{ count: number; total: string }>`SELECT count(*)::int AS count,
      sum(qty_delta_base)::text AS total FROM inventory_ledger
      WHERE company_id=${companyId} AND sku_id=${skuId}
        AND stock_location_id=${concurrentLocationId}`.execute(db);
    expect(evidence.rows[0]).toEqual({ count: 5, total: '16.6665' });
  });

  it('commits exactly one movement in a duplicate-source race without deadlock', async () => {
    const referenceId = randomUUID();
    const referenceLineId = randomUUID();
    const attempt = (key: string) =>
      service
        .post(actor, key, {
          posting_type: 'PURCHASE_RECEIPT',
          movement_type: 'PURCHASE_RECEIPT',
          stock_location_id: duplicateLocationId,
          sku_id: skuId,
          quantity: '7.5000',
          occurred_at: '2026-09-20T08:00:00Z',
          reference_type: 'PURCHASE_RECEIPT',
          reference_id: referenceId,
          reference_line_id: referenceLineId,
        })
        .then(() => 'committed' as const)
        .catch((error: unknown) => error);
    const results = await Promise.all([
      attempt('native-duplicate-a'),
      attempt('native-duplicate-b'),
    ]);
    expect(results.filter((result) => result === 'committed')).toHaveLength(1);
    expect(results.find((result) => result !== 'committed')).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    const evidence = await sql<{ ledger_count: number; balance: string }>`SELECT
      (SELECT count(*)::int FROM inventory_ledger
        WHERE company_id=${companyId} AND reference_id=${referenceId}) AS ledger_count,
      (SELECT qty_balance::text FROM stock_balances
        WHERE company_id=${companyId} AND sku_id=${skuId}
          AND stock_location_id=${duplicateLocationId}) AS balance`.execute(db);
    expect(evidence.rows[0]).toEqual({ ledger_count: 1, balance: '7.5000' });
  });

  it('rolls back the first balance row, ledger, audit, outbox, and idempotency together', async () => {
    const failing = new InventoryPostingService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new FailingNativeOutbox(),
    );
    const referenceId = randomUUID();
    await expect(
      failing.post(actor, 'native-rollback', {
        posting_type: 'PURCHASE_RECEIPT',
        movement_type: 'PURCHASE_RECEIPT',
        stock_location_id: rollbackLocationId,
        sku_id: skuId,
        quantity: '1.0000',
        occurred_at: '2026-09-20T08:00:00Z',
        reference_type: 'PURCHASE_RECEIPT',
        reference_id: referenceId,
        reference_line_id: randomUUID(),
      }),
    ).rejects.toThrow('injected native outbox failure');
    const evidence = await sql<{
      postings: number;
      ledger: number;
      balances: number;
      audits: number;
      outbox: number;
      idempotency: number;
    }>`SELECT
      (SELECT count(*)::int FROM inventory_postings WHERE reference_id=${referenceId}) AS postings,
      (SELECT count(*)::int FROM inventory_ledger WHERE reference_id=${referenceId}) AS ledger,
      (SELECT count(*)::int FROM stock_balances
        WHERE company_id=${companyId} AND stock_location_id=${rollbackLocationId}) AS balances,
      (SELECT count(*)::int FROM audit_logs
        WHERE company_id=${companyId} AND after_json->>'reference_id'=${referenceId}) AS audits,
      (SELECT count(*)::int FROM outbox_events
        WHERE company_id=${companyId} AND payload_json->>'reference_id'=${referenceId}) AS outbox,
      (SELECT count(*)::int FROM idempotency_keys
        WHERE company_id=${companyId} AND key_value='native-rollback') AS idempotency`.execute(db);
    expect(evidence.rows[0]).toEqual({
      postings: 0,
      ledger: 0,
      balances: 0,
      audits: 0,
      outbox: 0,
      idempotency: 0,
    });
  });

  it('commits one immutable zero-sum transfer pair with deterministic multi-location locks', async () => {
    await service.post(actor, `native-transfer-opening-${randomUUID()}`, {
      posting_type: 'OPENING_BALANCE',
      movement_type: 'OPENING_BALANCE',
      stock_location_id: rollbackLocationId,
      sku_id: skuId,
      sku_unit_id: skuUnitId,
      quantity: '5.0000',
      occurred_at: '2026-09-20T08:00:00Z',
      reference_type: 'MIGRATION',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
      source_system: 'F2A5_NATIVE',
      external_id: randomUUID(),
    });
    const referenceId = randomUUID();
    const referenceLineId = randomUUID();
    const result = await db.transaction().execute((transaction) =>
      service.postTransferPairsWithinTransaction(transaction, actor, randomUUID(), [
        {
          outbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_OUT',
            stock_location_id: rollbackLocationId,
            sku_id: skuId,
            sku_unit_id: skuUnitId,
            quantity: '3.0000',
            occurred_at: '2026-09-20T08:00:00Z',
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: referenceId,
            reference_line_id: referenceLineId,
          },
          inbound: {
            posting_type: 'TRANSFER_DISPATCH',
            movement_type: 'TRANSFER_IN',
            stock_location_id: transitLocationId,
            sku_id: skuId,
            sku_unit_id: skuUnitId,
            quantity: '3.0000',
            occurred_at: '2026-09-20T08:00:00Z',
            reference_type: 'TRANSFER_DISPATCH',
            reference_id: referenceId,
            reference_line_id: referenceLineId,
          },
        },
      ]),
    );
    expect(result.lines.map((line) => line.quantity_base)).toEqual(['-3.0000', '3.0000']);
    const evidence = await sql<{ lines: number; total: string }>`SELECT count(*)::int AS lines,
      sum(qty_delta_base)::text AS total FROM inventory_ledger
      WHERE company_id=${companyId} AND reference_type='TRANSFER_DISPATCH'
        AND reference_id=${referenceId}`.execute(db);
    expect(evidence.rows[0]).toEqual({ lines: 2, total: '0.0000' });
  });
});
