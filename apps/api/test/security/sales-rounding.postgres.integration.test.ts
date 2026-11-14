import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReadFixture } from '../helpers/sales-read.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)('L024-WR-01: migrasi native dan kompatibilitas', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesReadFixture>>;
  beforeAll(async () => {
    pg = await local024Postgres();
    const marker = await pg.pool.query<{ marker: string }>(
      "SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()",
    );
    expect(JSON.parse(marker.rows[0].marker)).toEqual({
      purpose: 'local024-draft-disposable',
      run: process.env.LOCAL024_RUN,
    });
    f = await salesReadFixture(pg.database);
  }, 60000);
  afterAll(async () => {
    await pg?.close();
  });
  it('migrasi data lama mempertahankan angka dan mengisi delta nol', async () => {
    const conn = await pg.pool.connect();
    try {
      await conn.query('BEGIN');
      // Rehearsal upgrade di transaksi fixture, tidak menulis ulang migration history.
      await conn.query(
        'ALTER TABLE sales_orders DROP CONSTRAINT sales_orders_total_with_rounding_check; ALTER TABLE sales_orders DROP COLUMN rounding_adjustment; ALTER TABLE sales_orders ADD CHECK(grand_total=subtotal-discount_total+tax_total+fee_total)',
      );
      const before = (
        await conn.query(
          'SELECT id,subtotal::text,tax_total::text,grand_total::text FROM sales_orders ORDER BY id',
        )
      ).rows;
      await conn.query(
        await readFile(
          new URL(
            '../../../../packages/database/migrations/000035_sales_rounding_adjustment.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      expect(
        (
          await conn.query(
            'SELECT id,subtotal::text,tax_total::text,grand_total::text FROM sales_orders ORDER BY id',
          )
        ).rows,
      ).toEqual(before);
      expect(
        (
          await conn.query<{ delta: string }>(
            'SELECT rounding_adjustment::text delta FROM sales_orders',
          )
        ).rows.every((row) => row.delta === '0.00'),
      ).toBe(true);
    } finally {
      await conn.query('ROLLBACK');
      conn.release();
    }
  });
  it.each([
    ['11.00', '-0.01', '10.01', '1.00'],
    ['12.00', '0.46', '10.49', '1.05'],
    ['6.00', '0.50', '5.00', '0.50'],
  ])('menerima invariant total %s, delta %s', async (grand, delta, subtotal, tax) => {
    const id = await f.order('ROUND-' + randomUUID());
    await sql`UPDATE sales_orders SET subtotal=${subtotal}::numeric,tax_total=${tax}::numeric,grand_total=${grand}::numeric,rounding_adjustment=${delta}::numeric WHERE id=${id}`.execute(
      pg.database,
    );
  });
  it('menolak persamaan salah', async () => {
    await expect(
      sql`UPDATE sales_orders SET rounding_adjustment=1 WHERE id=${f.first}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('tetap menolak nominal NULL/komponen negatif', async () => {
    await expect(
      sql`UPDATE sales_orders SET rounding_adjustment=NULL WHERE id=${f.first}`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23502' });
    await expect(
      sql`UPDATE sales_orders SET fee_total=-1,rounding_adjustment=1 WHERE id=${f.first}`.execute(
        pg.database,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('guard state/nomor/history tetap aktif', async () => {
    await expect(
      sql`UPDATE sales_orders SET status='POSTED' WHERE id=${f.first}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE sales_orders SET document_no='ATTACK' WHERE id=${f.first}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM sales_orders WHERE id=${f.first}`.execute(pg.database),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
