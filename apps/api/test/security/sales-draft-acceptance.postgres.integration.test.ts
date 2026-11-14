import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import {
  acceptanceAlias,
  setSalesAcceptanceAlias,
  pricedAcceptanceAlternate,
} from '../helpers/sales-acceptance.fixture.js';
import { salesDraftCreateSyntax } from '../../src/modules/sales/sales-draft-input.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'LOCAL024 penutupan: alias dan overflow qty_base',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let alternate: Awaited<ReturnType<typeof pricedAcceptanceAlternate>>;
    let tables: string[] = [];
    const checks: Record<string, unknown>[] = [];
    const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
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
    const line = () => ({
      sku_id: f.draftSku.id,
      unit_id: alternate.id,
      qty: '999999999999999.9999',
    });
    const precisionError = {
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ field: 'quantity', code: 'PRECISION_EXCEEDED', message: 'Decimal overflow' }],
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesOnlyFixture(pg.database);
      await setSalesAcceptanceAlias(f);
      alternate = await pricedAcceptanceAlternate(f);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          pg.database,
        )
      ).rows.map((r) => r.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'acceptance-native-proof.json'),
            JSON.stringify(
              { result: checks.length === 3 ? 'PASS' : 'FAIL', checks, tables: tables.length },
              null,
              2,
            ) + '\n',
          );
      } finally {
        await pg?.close();
      }
    });
    it('nama, SKU dan alias canonical ditemukan oleh kasir tanpa business write', async () => {
      const before = await snapshot();
      const productName = f.product.name;
      if (typeof productName !== 'string') throw Error('Nama produk canonical harus string.');
      const name = await f.lookup.lookup(f.cashier, { search: productName }, f.context);
      const alias = await f.lookup.lookup(
        f.cashier,
        { search: acceptanceAlias.toUpperCase() },
        f.context,
      );
      const sku = await f.lookup.lookup(f.cashier, { search: 'DRAFT-MTR-DEMO' }, f.context);
      expect(alias.items.map((r) => r.option_id).sort()).toEqual(
        name.items.map((r) => r.option_id).sort(),
      );
      expect(alias.items.some((r) => r.sku_id === f.draftSku.id)).toBe(true);
      expect(sku.items.length).toBe(2);
      expect(sku.items.every((r) => r.sku_id === f.draftSku.id)).toBe(true);
      expect(sku.items.find((r) => r.unit_id === alternate.id)).toMatchObject({
        conversion_to_base: '2.00000000',
        price_available: true,
      });
      expect(await snapshot()).toEqual(before);
      checks.push({ id: 'AC003_NAME_SKU_ALIAS', result: 'PASS', unchangedTables: tables.length });
    });
    it('qty sah menurut syntax tetapi base overflow menolak create tanpa residu', async () => {
      const input = f.draftInput({ items: [line()] });
      expect(salesDraftCreateSyntax.safeParse(input).success).toBe(true);
      const before = await snapshot();
      await expect(
        f.writer.create(f.cashier, randomUUID(), input, f.context),
      ).rejects.toMatchObject(precisionError);
      expect(await snapshot()).toEqual(before);
      checks.push({
        id: 'AC005_CREATE_OVERFLOW',
        result: 'PASS',
        qty: line().qty,
        factor: '2.00000000',
        beforeHash: hash(before),
        afterHash: hash(await snapshot()),
        unchangedTables: tables.length,
      });
    });
    it('base overflow menolak update dan menjaga seluruh draf lama', async () => {
      const row = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      const before = await snapshot();
      await expect(
        f.writer.update(
          f.cashier,
          randomUUID(),
          row.id,
          1,
          { items: [{ id: row.items[0]!.id, ...line() }] },
          f.context,
        ),
      ).rejects.toMatchObject(precisionError);
      expect(await snapshot()).toEqual(before);
      expect(await f.reader.detail(f.cashier, row.id)).toMatchObject({
        id: row.id,
        document_no: row.document_no,
        version_no: 1,
      });
      checks.push({
        id: 'AC005_UPDATE_OVERFLOW',
        result: 'PASS',
        unchangedTables: tables.length,
        beforeHash: hash(before),
        afterHash: hash(await snapshot()),
      });
    });
  },
);
