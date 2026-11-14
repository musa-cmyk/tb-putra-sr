import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { salesDraftCreateSyntax } from '../../src/modules/sales/sales-draft-input.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'LOCAL024 AC005/006/016: batas unit dan ownership',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let tables: string[] = [];
    const checks: Record<string, unknown>[] = [];
    const snapshot = async () => {
      const state: Record<string, unknown[]> = {};
      for (const table of tables)
        state[table] = (
          await sql`SELECT to_jsonb(t) row_snapshot FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
            pg.database,
          )
        ).rows;
      return state;
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesOnlyFixture(pg.database);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          pg.database,
        )
      ).rows.map((row) => row.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'runtime-boundary-proof.json'),
            JSON.stringify(
              { result: checks.length === 7 ? 'PASS' : 'FAIL', tables: tables.length, checks },
              null,
              2,
            ) + '\n',
          );
      } finally {
        await pg?.close();
      }
    });
    it('satuan berskala nol menolak pecahan meskipun syntax umum sah', async () => {
      const input = f.draftInput({
        items: [{ sku_id: f.sku.id, unit_id: f.unit.id, qty: '0.5000' }],
      });
      expect(salesDraftCreateSyntax.safeParse(input).success).toBe(true);
      const before = await snapshot();
      await expect(
        f.writer.create(f.cashier, randomUUID(), input, f.context),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        fieldErrors: [expect.objectContaining({ field: 'qty', code: 'UNIT_SCALE_INVALID' })],
      });
      expect(await snapshot()).toEqual(before);
      checks.push({ id: 'AC005_UNIT_SCALE_ZERO', result: 'PASS', unchangedTables: tables.length });
    });
    it('unit canonical milik SKU lain tidak dapat dipasangkan ke SKU draf', async () => {
      const before = await snapshot();
      await expect(
        f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({ items: [{ sku_id: f.draftSku.id, unit_id: f.unit.id, qty: '1.0000' }] }),
          f.context,
        ),
      ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
      expect(await snapshot()).toEqual(before);
      checks.push({ id: 'AC006_WRONG_SKU_UNIT', result: 'PASS', unchangedTables: tables.length });
    });
    it.each(['postgresql://example.invalid/never-connect', 'postgresql://127.0.0.1/retained_uat'])(
      'target di luar kontrak ditolak sebelum dipakai: %s',
      async (address) => {
        const before = await snapshot();
        await expect(
          SalesDraftRuntime.verifiedDemo(pg.database, address, process.env.LOCAL024_RUN!),
        ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
        expect(await snapshot()).toEqual(before);
        checks.push({
          id: 'AC016_ADDRESS_' + (address.includes('example.invalid') ? 'EXTERNAL' : 'WRONG_NAME'),
          result: 'PASS',
          unchangedTables: tables.length,
        });
      },
    );
    it.each(['purpose', 'run', 'malformed'])(
      'runtime yang semula sah menolak marker %s yang salah',
      async (kind) => {
        const row = (
          await sql<{
            name: string;
            marker: string | null;
          }>`SELECT current_database() name, shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
            pg.database,
          )
        ).rows[0]!;
        if (!row.marker || row.name !== 'pricing_test_local024_' + process.env.LOCAL024_RUN)
          throw Error('Target fault bukan fixture owned.');
        const original = row.marker,
          marker = JSON.parse(original) as { purpose: string; run: string };
        const invalid =
          kind === 'malformed'
            ? '{ invalid-json'
            : JSON.stringify({ ...marker, [kind]: 'LOCAL024_NEGATIVE_SYNTHETIC_ONLY' });
        const before = await snapshot();
        try {
          // Hanya metadata database baru milik kampanye ini; dipulihkan persis di finally.
          await sql`COMMENT ON DATABASE ${sql.id(row.name)} IS ${sql.lit(invalid)}`.execute(
            pg.database,
          );
          await expect(
            SalesDraftRuntime.verifiedDemo(
              pg.database,
              process.env.PRICING_TEST_DATABASE_URL!,
              process.env.LOCAL024_RUN!,
            ),
          ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
          await expect(
            f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
          ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
          expect(await snapshot()).toEqual(before);
        } finally {
          await sql`COMMENT ON DATABASE ${sql.id(row.name)} IS ${sql.lit(original)}`.execute(
            pg.database,
          );
        }
        const restored = (
          await sql<{
            marker: string;
          }>`SELECT shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
            pg.database,
          )
        ).rows[0]!.marker;
        expect(restored).toBe(original);
        expect(await snapshot()).toEqual(before);
        checks.push({
          id: 'AC016_MARKER_' + kind.toUpperCase(),
          result: 'PASS',
          unchangedTables: tables.length,
          markerRestoredExactly: true,
        });
      },
    );
  },
);
