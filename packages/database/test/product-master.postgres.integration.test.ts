import { randomUUID } from 'node:crypto';
import { createPool } from '../src/index.js';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

interface PgErrorShape {
  code?: string;
  constraint?: string;
}

describe.skipIf(!runNative)('F1-A.1 PostgreSQL-native product master constraints', () => {
  let pool: Pool;
  const companyId = randomUUID();
  const userId = randomUUID();
  const categoryId = randomUUID();
  const productId = randomUUID();
  const baseUnitId = randomUUID();
  const alternateUnitId = randomUUID();
  const firstSkuId = randomUUID();
  const secondSkuId = randomUUID();

  async function insertSkuWithBase(
    client: PoolClient,
    skuId: string,
    skuCode: string,
  ): Promise<string> {
    const skuUnitId = randomUUID();
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [skuId, companyId, productId, skuCode, baseUnitId, userId],
      );
      await client.query(
        `INSERT INTO sku_units(
           id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
         ) VALUES ($1,$2,$3,$4,1.00000000,'2026-01-01T00:00:00Z',$5)`,
        [skuUnitId, companyId, skuId, baseUnitId, userId],
      );
      await client.query('COMMIT');
      return skuUnitId;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl)
      throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    pool = createPool(databaseUrl);
    await pool.query(
      `INSERT INTO companies(id,code,name) VALUES ($1,$2,'F1-A.1 PostgreSQL native')`,
      [companyId, `F1A-${companyId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO users(id,company_id,username,account_status,created_by)
       VALUES ($1,$2,$3,'ACTIVE',$1)`,
      [userId, companyId, `f1a-${userId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO categories(id,company_id,code,name,created_by)
       VALUES ($1,$2,'NATIVE','Native category',$3)`,
      [categoryId, companyId, userId],
    );
    await pool.query(
      `INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
       ($1,$3,'PCS','Piece','COUNT',0,$4),
       ($2,$3,'BOX','Box','COUNT',0,$4)`,
      [baseUnitId, alternateUnitId, companyId, userId],
    );
    await pool.query(
      `INSERT INTO products(id,company_id,code,name,category_id,created_by)
       VALUES ($1,$2,'NATIVE-PRODUCT','Native product',$3,$4)`,
      [productId, companyId, categoryId, userId],
    );
    for (const [skuId, skuCode] of [
      [firstSkuId, 'NATIVE-SKU-1'],
      [secondSkuId, 'NATIVE-SKU-2'],
    ] as const) {
      const client = await pool.connect();
      try {
        await insertSkuWithBase(client, skuId, skuCode);
      } finally {
        client.release();
      }
    }
  });

  afterAll(async () => pool.end());

  it('installs the PostgreSQL GiST exclusion contract with btree_gist', async () => {
    const result = await pool.query<{ extension_name: string; constraint_type: string }>(`
      SELECT extension.extname AS extension_name, pgcon.contype AS constraint_type
      FROM pg_extension extension
      CROSS JOIN pg_constraint pgcon
      WHERE extension.extname='btree_gist'
        AND pgcon.conname='sku_units_effective_no_overlap_excl'
    `);
    expect(result.rows).toEqual([{ extension_name: 'btree_gist', constraint_type: 'x' }]);
  });

  it('rejects an overlapping effective range at the exclusion constraint', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(
        `INSERT INTO sku_units(
           id,company_id,sku_id,unit_id,conversion_to_base,revision_no,
           effective_from,effective_to,created_by
         ) VALUES ($1,$2,$3,$4,12,1,'2026-01-01T00:00:00Z','2026-04-01T00:00:00Z',$5)`,
        [randomUUID(), companyId, firstSkuId, alternateUnitId, userId],
      );
      await client.query('SAVEPOINT before_overlap');
      let failure: PgErrorShape | undefined;
      try {
        await client.query(
          `INSERT INTO sku_units(
             id,company_id,sku_id,unit_id,conversion_to_base,revision_no,
             effective_from,effective_to,created_by
           ) VALUES ($1,$2,$3,$4,24,2,'2026-03-01T00:00:00Z','2026-06-01T00:00:00Z',$5)`,
          [randomUUID(), companyId, firstSkuId, alternateUnitId, userId],
        );
      } catch (error) {
        failure = error as PgErrorShape;
        await client.query('ROLLBACK TO SAVEPOINT before_overlap');
      }
      expect(failure).toMatchObject({
        code: '23P01',
        constraint: 'sku_units_effective_no_overlap_excl',
      });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('serializes concurrent company-wide barcode claims so exactly one commits', async () => {
    const barcode = `00${Date.now()}`;
    const claim = async (skuId: string): Promise<'committed' | PgErrorShape> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE product_skus
           SET barcode=$1,version_no=version_no+1,updated_at=clock_timestamp(),updated_by=$2
           WHERE company_id=$3 AND id=$4`,
          [barcode, userId, companyId, skuId],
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

    const results = await Promise.all([claim(firstSkuId), claim(secondSkuId)]);
    expect(results.filter((result) => result === 'committed')).toHaveLength(1);
    expect(results.filter((result) => result !== 'committed')).toHaveLength(1);
    expect(results.find((result) => result !== 'committed')).toMatchObject({
      code: '23505',
      constraint: 'barcode_registry_barcode_uq',
    });
    const persisted = await pool.query<{ registry_count: number; target_count: number }>(
      `SELECT
         (SELECT count(*)::int FROM barcode_registry
          WHERE company_id=$1 AND barcode=$2) AS registry_count,
         (SELECT count(*)::int FROM product_skus
          WHERE company_id=$1 AND barcode=$2) AS target_count`,
      [companyId, barcode],
    );
    expect(persisted.rows[0]).toEqual({ registry_count: 1, target_count: 1 });
  });

  it('serializes the same barcode across SKU and SKU-unit target types', async () => {
    const skuTargetId = randomUUID();
    const unitOwnerSkuId = randomUUID();
    const firstClient = await pool.connect();
    const secondClient = await pool.connect();
    let skuUnitTargetId: string;
    try {
      await insertSkuWithBase(firstClient, skuTargetId, `NATIVE-SKU-${skuTargetId.slice(0, 8)}`);
      skuUnitTargetId = await insertSkuWithBase(
        secondClient,
        unitOwnerSkuId,
        `NATIVE-SKU-${unitOwnerSkuId.slice(0, 8)}`,
      );
    } finally {
      firstClient.release();
      secondClient.release();
    }
    const barcode = `CROSS-${Date.now()}`;
    const claim = async (
      table: 'product_skus' | 'sku_units',
      id: string,
    ): Promise<'committed' | PgErrorShape> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE ${table}
           SET barcode=$1,version_no=version_no+1,updated_at=clock_timestamp(),updated_by=$2
           WHERE company_id=$3 AND id=$4`,
          [barcode, userId, companyId, id],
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

    const results = await Promise.all([
      claim('product_skus', skuTargetId),
      claim('sku_units', skuUnitTargetId),
    ]);
    expect(results.filter((result) => result === 'committed')).toHaveLength(1);
    expect(results.find((result) => result !== 'committed')).toMatchObject({
      code: '23505',
      constraint: 'barcode_registry_barcode_uq',
    });
    const persisted = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM barcode_registry
       WHERE company_id=$1 AND barcode=$2`,
      [companyId, barcode],
    );
    expect(persisted.rows[0]?.count).toBe(1);
  });

  it('keeps claims permanent and rolls back a target update with its registry claim', async () => {
    const rollbackSkuId = randomUUID();
    const client = await pool.connect();
    try {
      await insertSkuWithBase(client, rollbackSkuId, `ROLLBACK-${rollbackSkuId.slice(0, 8)}`);
      await client.query('BEGIN');
      await client.query(
        `UPDATE product_skus
         SET barcode='ROLLBACK-CLAIM',version_no=version_no+1,updated_at=clock_timestamp(),updated_by=$1
         WHERE company_id=$2 AND id=$3`,
        [userId, companyId, rollbackSkuId],
      );
      await client.query('ROLLBACK');
      const rolledBack = await pool.query<{ barcode: string | null; count: number }>(
        `SELECT sku.barcode,
           (SELECT count(*)::int FROM barcode_registry registry
            WHERE registry.company_id=$1 AND registry.barcode='ROLLBACK-CLAIM') AS count
         FROM product_skus sku WHERE sku.company_id=$1 AND sku.id=$2`,
        [companyId, rollbackSkuId],
      );
      expect(rolledBack.rows[0]).toEqual({ barcode: null, count: 0 });

      await client.query('BEGIN');
      await client.query(
        `UPDATE product_skus
         SET barcode='PERMANENT-CLAIM',version_no=version_no+1,updated_at=clock_timestamp(),updated_by=$1
         WHERE company_id=$2 AND id=$3`,
        [userId, companyId, rollbackSkuId],
      );
      await client.query('COMMIT');
      let mutationFailure: PgErrorShape | undefined;
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE product_skus
           SET barcode=NULL,version_no=version_no+1,updated_at=clock_timestamp(),updated_by=$1
           WHERE company_id=$2 AND id=$3`,
          [userId, companyId, rollbackSkuId],
        );
        await client.query('COMMIT');
      } catch (error) {
        mutationFailure = error as PgErrorShape;
        await client.query('ROLLBACK');
      }
      expect(mutationFailure).toMatchObject({ code: '23514' });
      const permanent = await pool.query<{ barcode: string; count: number }>(
        `SELECT sku.barcode,
           (SELECT count(*)::int FROM barcode_registry registry
            WHERE registry.company_id=$1 AND registry.barcode='PERMANENT-CLAIM') AS count
         FROM product_skus sku WHERE sku.company_id=$1 AND sku.id=$2`,
        [companyId, rollbackSkuId],
      );
      expect(permanent.rows[0]).toEqual({ barcode: 'PERMANENT-CLAIM', count: 1 });
    } finally {
      client.release();
    }
  });
});
