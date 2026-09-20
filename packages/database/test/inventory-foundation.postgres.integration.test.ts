import { randomUUID } from 'node:crypto';
import { createPool } from '../src/index.js';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

interface PgErrorShape {
  code?: string;
  constraint?: string;
}

describe.skipIf(!runNative)('F2-A.1 PostgreSQL-native inventory constraints', () => {
  let pool: Pool;
  const companyId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const warehouseId = randomUUID();
  const categoryId = randomUUID();
  const unitId = randomUUID();
  const productId = randomUUID();
  const skuId = randomUUID();
  const skuUnitId = randomUUID();
  const locationId = randomUUID();

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    }
    pool = createPool(databaseUrl);
    await pool.query(
      `INSERT INTO companies(id,code,name) VALUES ($1,$2,'F2-A.1 PostgreSQL native')`,
      [companyId, `F2A-${companyId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO users(id,company_id,username,account_status,created_by)
       VALUES ($1,$2,$3,'ACTIVE',$1)`,
      [userId, companyId, `f2a-${userId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO branches(id,company_id,code,name,address_json,created_by)
       VALUES ($1,$2,'NATIVE','Native branch','{}',$3)`,
      [branchId, companyId, userId],
    );
    await pool.query(
      `INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by)
       VALUES ($1,$2,$3,'NATIVE','Native warehouse','{}',$4)`,
      [warehouseId, companyId, branchId, userId],
    );
    await pool.query(
      `INSERT INTO categories(id,company_id,code,name,created_by)
       VALUES ($1,$2,'NATIVE','Native category',$3)`,
      [categoryId, companyId, userId],
    );
    await pool.query(
      `INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
       VALUES ($1,$2,'PCS','Piece','COUNT',4,$3)`,
      [unitId, companyId, userId],
    );
    await pool.query(
      `INSERT INTO products(id,company_id,code,name,category_id,created_by)
       VALUES ($1,$2,'NATIVE','Native product',$3,$4)`,
      [productId, companyId, categoryId, userId],
    );
    const productClient = await pool.connect();
    try {
      await productClient.query('BEGIN');
      await productClient.query(
        `INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
         VALUES ($1,$2,$3,'NATIVE-SKU',$4,$5)`,
        [skuId, companyId, productId, unitId, userId],
      );
      await productClient.query(
        `INSERT INTO sku_units(
           id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
         ) VALUES ($1,$2,$3,$4,1,'2026-01-01T00:00:00Z',$5)`,
        [skuUnitId, companyId, skuId, unitId, userId],
      );
      await productClient.query('COMMIT');
    } catch (error) {
      await productClient.query('ROLLBACK');
      throw error;
    } finally {
      productClient.release();
    }
    await pool.query(
      `INSERT INTO stock_locations(
         id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
       ) VALUES ($1,$2,$3,$4,'WAREHOUSE','MAIN','Main warehouse',true,$5)`,
      [locationId, companyId, branchId, warehouseId, userId],
    );
  });

  afterAll(async () => pool.end());

  it('serializes duplicate canonical source movements so exactly one commits', async () => {
    const referenceId = randomUUID();
    const referenceLineId = randomUUID();
    const createMovement = async (): Promise<'committed' | PgErrorShape> => {
      const client = await pool.connect();
      const postingId = randomUUID();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO inventory_postings(
             id,company_id,occurred_at,reference_type,reference_id,posting_type,
             idempotency_key,correlation_id,posted_by
           ) VALUES ($1,$2,clock_timestamp(),'PURCHASE_RECEIPT',$3,'PURCHASE_RECEIPT',
             $4,$5,$6)`,
          [postingId, companyId, referenceId, randomUUID(), randomUUID(), userId],
        );
        const correlation = await client.query<{ correlation_id: string }>(
          'SELECT correlation_id FROM inventory_postings WHERE id=$1',
          [postingId],
        );
        await client.query(
          `INSERT INTO inventory_ledger(
             id,company_id,inventory_posting_id,sequence_no,occurred_at,created_by,
             correlation_id,sku_id,stock_location_id,movement_type,qty_delta_base,
             reference_type,reference_id,reference_line_id
           ) VALUES ($1,$2,$3,1,clock_timestamp(),$4,$5,$6,$7,'PURCHASE_RECEIPT',1,
             'PURCHASE_RECEIPT',$8,$9)`,
          [
            randomUUID(),
            companyId,
            postingId,
            userId,
            correlation.rows[0]?.correlation_id,
            skuId,
            locationId,
            referenceId,
            referenceLineId,
          ],
        );
        await client.query('COMMIT');
        return 'committed';
      } catch (error) {
        await client.query('ROLLBACK');
        return error as PgErrorShape;
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([createMovement(), createMovement()]);
    expect(results.filter((result) => result === 'committed')).toHaveLength(1);
    expect(results.find((result) => result !== 'committed')).toMatchObject({
      code: '23505',
      constraint: 'inventory_ledger_source_movement_uq',
    });
    const persisted = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM inventory_ledger
       WHERE company_id=$1 AND reference_type='PURCHASE_RECEIPT' AND reference_id=$2
         AND reference_line_id=$3 AND sku_id=$4 AND stock_location_id=$5`,
      [companyId, referenceId, referenceLineId, skuId, locationId],
    );
    expect(persisted.rows[0]?.count).toBe(1);
  });

  it('serializes duplicate balance dimensions so exactly one initial projection commits', async () => {
    const balanceLocationId = randomUUID();
    await pool.query(
      `INSERT INTO stock_locations(
         id,company_id,location_type,code,name,sellable,created_by
       ) VALUES ($1,$2,'QUARANTINE',$3,'Concurrent balance location',false,$4)`,
      [balanceLocationId, companyId, `BAL-${balanceLocationId.slice(0, 8)}`, userId],
    );
    const createBalance = async (): Promise<'committed' | PgErrorShape> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO stock_balances(
             company_id,sku_id,stock_location_id,qty_balance,reserved_qty,created_by
           ) VALUES ($1,$2,$3,0,0,$4)`,
          [companyId, skuId, balanceLocationId, userId],
        );
        await client.query('COMMIT');
        return 'committed';
      } catch (error) {
        await client.query('ROLLBACK');
        return error as PgErrorShape;
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([createBalance(), createBalance()]);
    expect(results.filter((result) => result === 'committed')).toHaveLength(1);
    expect(results.find((result) => result !== 'committed')).toMatchObject({
      code: '23505',
      constraint: 'stock_balances_pk',
    });
    const persisted = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM stock_balances
       WHERE company_id=$1 AND sku_id=$2 AND stock_location_id=$3`,
      [companyId, skuId, balanceLocationId],
    );
    expect(persisted.rows[0]?.count).toBe(1);
  });
});
