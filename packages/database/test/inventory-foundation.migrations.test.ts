import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrationsDirectory = resolve(fileURLToPath(new URL('../migrations', import.meta.url)));
const ids = {
  companyA: '51000000-0000-4000-8000-000000000001',
  companyB: '51000000-0000-4000-8000-000000000002',
  userA: '51000000-0000-4000-8000-000000000003',
  userB: '51000000-0000-4000-8000-000000000004',
  branchA: '51000000-0000-4000-8000-000000000005',
  branchB: '51000000-0000-4000-8000-000000000006',
  warehouseA: '51000000-0000-4000-8000-000000000007',
  warehouseB: '51000000-0000-4000-8000-000000000008',
  categoryA: '51000000-0000-4000-8000-000000000009',
  categoryB: '51000000-0000-4000-8000-000000000010',
  unitA: '51000000-0000-4000-8000-000000000011',
  unitB: '51000000-0000-4000-8000-000000000012',
  productA: '51000000-0000-4000-8000-000000000013',
  productB: '51000000-0000-4000-8000-000000000014',
  skuA: '51000000-0000-4000-8000-000000000015',
  skuB: '51000000-0000-4000-8000-000000000016',
  skuUnitA: '51000000-0000-4000-8000-000000000017',
  skuUnitB: '51000000-0000-4000-8000-000000000018',
  locationA: '51000000-0000-4000-8000-000000000019',
  locationB: '51000000-0000-4000-8000-000000000020',
} as const;

describe('F2-A.1 inventory database foundation', () => {
  const db = new PGlite({ extensions: { btree_gist } });

  beforeAll(async () => {
    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of files) {
      await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
    }
    await db.exec(`
      INSERT INTO companies(id,code,name) VALUES
        ('${ids.companyA}','F2A-A','F2-A Company A'),
        ('${ids.companyB}','F2A-B','F2-A Company B');
      INSERT INTO users(id,company_id,username,account_status,created_by) VALUES
        ('${ids.userA}','${ids.companyA}','f2a-user-a','ACTIVE','${ids.userA}'),
        ('${ids.userB}','${ids.companyB}','f2a-user-b','ACTIVE','${ids.userB}');
      INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
        ('${ids.branchA}','${ids.companyA}','A','Branch A','{}','${ids.userA}'),
        ('${ids.branchB}','${ids.companyB}','B','Branch B','{}','${ids.userB}');
      INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
        ('${ids.warehouseA}','${ids.companyA}','${ids.branchA}','A','Warehouse A','{}','${ids.userA}'),
        ('${ids.warehouseB}','${ids.companyB}','${ids.branchB}','B','Warehouse B','{}','${ids.userB}');
      INSERT INTO categories(id,company_id,code,name,created_by) VALUES
        ('${ids.categoryA}','${ids.companyA}','A','Category A','${ids.userA}'),
        ('${ids.categoryB}','${ids.companyB}','B','Category B','${ids.userB}');
      INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
        ('${ids.unitA}','${ids.companyA}','PCS','Piece','COUNT',4,'${ids.userA}'),
        ('${ids.unitB}','${ids.companyB}','PCS','Piece','COUNT',4,'${ids.userB}');
      INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
        ('${ids.productA}','${ids.companyA}','A','Product A','${ids.categoryA}','${ids.userA}'),
        ('${ids.productB}','${ids.companyB}','B','Product B','${ids.categoryB}','${ids.userB}');
      BEGIN;
      INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES
        ('${ids.skuA}','${ids.companyA}','${ids.productA}','SKU-A','${ids.unitA}','${ids.userA}'),
        ('${ids.skuB}','${ids.companyB}','${ids.productB}','SKU-B','${ids.unitB}','${ids.userB}');
      INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES
        ('${ids.skuUnitA}','${ids.companyA}','${ids.skuA}','${ids.unitA}',1,'2026-01-01Z','${ids.userA}'),
        ('${ids.skuUnitB}','${ids.companyB}','${ids.skuB}','${ids.unitB}',1,'2026-01-01Z','${ids.userB}');
      COMMIT;
      INSERT INTO stock_locations(
        id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
      ) VALUES
        ('${ids.locationA}','${ids.companyA}','${ids.branchA}','${ids.warehouseA}',
          'WAREHOUSE','MAIN','Main A',true,'${ids.userA}'),
        ('${ids.locationB}','${ids.companyB}','${ids.branchB}','${ids.warehouseB}',
          'WAREHOUSE','MAIN','Main B',true,'${ids.userB}');
    `);
  }, 60_000);

  afterAll(async () => db.close());

  it('creates the locked inventory tables with numeric(19,4) quantity precision', async () => {
    const tables = await db.query<{ tablename: string }>(`
      SELECT tablename FROM pg_tables
      WHERE schemaname='public' AND tablename IN (
        'stock_locations','inventory_postings','inventory_ledger','stock_balances'
      ) ORDER BY tablename
    `);
    expect(tables.rows.map((row) => row.tablename)).toEqual([
      'inventory_ledger',
      'inventory_postings',
      'stock_balances',
      'stock_locations',
    ]);
    const columns = await db.query<{
      column_name: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(`
      SELECT column_name,numeric_precision,numeric_scale
      FROM information_schema.columns
      WHERE table_schema='public'
        AND ((table_name='inventory_ledger' AND column_name='qty_delta_base')
          OR (table_name='stock_balances' AND column_name IN ('qty_balance','reserved_qty','available_qty')))
      ORDER BY column_name
    `);
    expect(columns.rows).toEqual([
      { column_name: 'available_qty', numeric_precision: 19, numeric_scale: 4 },
      { column_name: 'qty_balance', numeric_precision: 19, numeric_scale: 4 },
      { column_name: 'qty_delta_base', numeric_precision: 19, numeric_scale: 4 },
      { column_name: 'reserved_qty', numeric_precision: 19, numeric_scale: 4 },
    ]);
  });

  it('preserves signed four-decimal base quantities and derives available quantity', async () => {
    const postingId = '52000000-0000-4000-8000-000000000001';
    const ledgerId = '52000000-0000-4000-8000-000000000002';
    await db.exec(`
      INSERT INTO inventory_postings(
        id,company_id,occurred_at,reference_type,reference_id,posting_type,
        idempotency_key,correlation_id,posted_by
      ) VALUES (
        '${postingId}','${ids.companyA}','2026-01-02Z','STOCK_ADJUSTMENT',
        '52000000-0000-4000-8000-000000000003','PURCHASE_RECEIPT',
        'posting-precision','corr-precision','${ids.userA}'
      );
      INSERT INTO inventory_ledger(
        id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,
        sku_id,stock_location_id,movement_type,qty_delta_base,unit_cost,value_delta,
        reference_type,reference_id
      ) VALUES (
        '${ledgerId}','${ids.companyA}','${postingId}',1,'2026-01-02Z','${ids.userA}',
        'corr-precision','${ids.skuA}','${ids.locationA}','PURCHASE_RECEIPT',123.4567,
        10.125000,1249.99,'STOCK_ADJUSTMENT','52000000-0000-4000-8000-000000000003'
      );
      INSERT INTO stock_balances(
        company_id,sku_id,stock_location_id,qty_balance,reserved_qty,average_cost,
        last_ledger_id,created_by
      ) VALUES (
        '${ids.companyA}','${ids.skuA}','${ids.locationA}',123.4567,3.4567,10.125000,
        '${ledgerId}','${ids.userA}'
      );
    `);
    const result = await db.query<{
      quantity: string;
      balance: string;
      available: string;
    }>(`
      SELECT ledger.qty_delta_base::text AS quantity,
        balance.qty_balance::text AS balance,balance.available_qty::text AS available
      FROM inventory_ledger ledger
      JOIN stock_balances balance ON balance.last_ledger_id=ledger.id
      WHERE ledger.id='${ledgerId}'
    `);
    expect(result.rows[0]).toEqual({
      quantity: '123.4567',
      balance: '123.4567',
      available: '120.0000',
    });
  });

  it('rejects cross-company locations, SKUs and ledger references', async () => {
    await expect(
      db.exec(`INSERT INTO stock_locations(
        id,company_id,branch_id,warehouse_id,location_type,code,name,created_by
      ) VALUES (
        '53000000-0000-4000-8000-000000000001','${ids.companyA}','${ids.branchB}',
        '${ids.warehouseB}','WAREHOUSE','CROSS','Cross','${ids.userA}'
      )`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO stock_balances(
        company_id,sku_id,stock_location_id,qty_balance,created_by
      ) VALUES ('${ids.companyA}','${ids.skuB}','${ids.locationA}',1,'${ids.userA}')`),
    ).rejects.toThrow();
  });

  it('enforces append-only evidence and canonical source movement uniqueness', async () => {
    const postingA = '54000000-0000-4000-8000-000000000001';
    const postingB = '54000000-0000-4000-8000-000000000002';
    const referenceId = '54000000-0000-4000-8000-000000000003';
    const lineA = '54000000-0000-4000-8000-000000000004';
    const lineB = '54000000-0000-4000-8000-000000000005';
    await db.exec(`
      INSERT INTO inventory_postings(
        id,company_id,occurred_at,reference_type,reference_id,posting_type,
        idempotency_key,correlation_id,posted_by
      ) VALUES
        ('${postingA}','${ids.companyA}','2026-02-01Z','PURCHASE_RECEIPT','${referenceId}',
          'PURCHASE_RECEIPT','posting-source-a','corr-source-a','${ids.userA}'),
        ('${postingB}','${ids.companyA}','2026-02-01Z','PURCHASE_RECEIPT','${referenceId}',
          'PURCHASE_RECEIPT','posting-source-b','corr-source-b','${ids.userA}');
      INSERT INTO inventory_ledger(
        id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,
        sku_id,stock_location_id,movement_type,qty_delta_base,reference_type,reference_id,
        reference_line_id
      ) VALUES
        ('54000000-0000-4000-8000-000000000006','${ids.companyA}','${postingA}',1,
          '2026-02-01Z','${ids.userA}','corr-source-a','${ids.skuA}','${ids.locationA}',
          'PURCHASE_RECEIPT',1,'PURCHASE_RECEIPT','${referenceId}','${lineA}'),
        ('54000000-0000-4000-8000-000000000007','${ids.companyA}','${postingA}',2,
          '2026-02-01Z','${ids.userA}','corr-source-a','${ids.skuA}','${ids.locationA}',
          'PURCHASE_RECEIPT',2,'PURCHASE_RECEIPT','${referenceId}','${lineB}');
    `);
    await expect(
      db.exec(`INSERT INTO inventory_ledger(
        id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,correlation_id,
        sku_id,stock_location_id,movement_type,qty_delta_base,reference_type,reference_id,
        reference_line_id
      ) VALUES (
        '54000000-0000-4000-8000-000000000008','${ids.companyA}','${postingB}',1,
        '2026-02-01Z','${ids.userA}','corr-source-b','${ids.skuA}','${ids.locationA}',
        'PURCHASE_RECEIPT',3,'PURCHASE_RECEIPT','${referenceId}','${lineA}'
      )`),
    ).rejects.toThrow();
    await expect(
      db.exec(
        `UPDATE inventory_ledger SET qty_delta_base=9 WHERE id='54000000-0000-4000-8000-000000000006'`,
      ),
    ).rejects.toThrow('append-only');
    await expect(
      db.exec(`DELETE FROM inventory_ledger WHERE id='54000000-0000-4000-8000-000000000006'`),
    ).rejects.toThrow('append-only');
    await expect(
      db.exec(`UPDATE inventory_postings SET occurred_at=now() WHERE id='${postingA}'`),
    ).rejects.toThrow('append-only');
  });

  it('enforces one balance per dimension and versioned projection updates', async () => {
    await expect(
      db.exec(`INSERT INTO stock_balances(
        company_id,sku_id,stock_location_id,qty_balance,created_by
      ) VALUES ('${ids.companyA}','${ids.skuA}','${ids.locationA}',1,'${ids.userA}')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`UPDATE stock_balances SET qty_balance=124,version_no=2
        WHERE company_id='${ids.companyA}' AND sku_id='${ids.skuA}'
          AND stock_location_id='${ids.locationA}'`),
    ).rejects.toThrow('canonical inventory ledger evidence');
    await db.exec(`UPDATE stock_balances
      SET qty_balance=126.4567,last_ledger_id='54000000-0000-4000-8000-000000000007',
        reconciled_at=now(),version_no=2,updated_at=now(),updated_by='${ids.userA}'
      WHERE company_id='${ids.companyA}' AND sku_id='${ids.skuA}'
        AND stock_location_id='${ids.locationA}'`);
  });

  it('requires permanent unique migration lineage for opening balances', async () => {
    const openingId = '55000000-0000-4000-8000-000000000001';
    await expect(
      db.exec(`INSERT INTO inventory_postings(
        id,company_id,occurred_at,reference_type,reference_id,posting_type,
        idempotency_key,correlation_id,posted_by
      ) VALUES (
        '55000000-0000-4000-8000-000000000002','${ids.companyA}','2026-01-01Z',
        'MIGRATION','${openingId}','OPENING_BALANCE','opening-missing','corr-opening-missing',
        '${ids.userA}'
      )`),
    ).rejects.toThrow();
    await db.exec(`INSERT INTO inventory_postings(
      id,company_id,occurred_at,reference_type,reference_id,posting_type,
      idempotency_key,correlation_id,posted_by,source_system,external_id
    ) VALUES (
      '${openingId}','${ids.companyA}','2026-01-01Z','MIGRATION','${openingId}',
      'OPENING_BALANCE','opening-valid','corr-opening-valid','${ids.userA}',
      'LEGACY_TBPSR','OPENING-001'
    )`);
    await expect(
      db.exec(`INSERT INTO inventory_postings(
        id,company_id,occurred_at,reference_type,reference_id,posting_type,
        idempotency_key,correlation_id,posted_by,source_system,external_id
      ) VALUES (
        '55000000-0000-4000-8000-000000000003','${ids.companyA}','2026-01-01Z',
        'MIGRATION','55000000-0000-4000-8000-000000000003','OPENING_BALANCE',
        'opening-duplicate','corr-opening-duplicate','${ids.userA}',
        'LEGACY_TBPSR','OPENING-001'
      )`),
    ).rejects.toThrow();
  });
});
