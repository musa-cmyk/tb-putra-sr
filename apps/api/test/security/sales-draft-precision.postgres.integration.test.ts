import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyAlternate, salesOnlyFixture } from '../helpers/sales-only.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL024 AC-005: konversi qty_base harus eksak', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>;
  let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
  let alternate: Awaited<ReturnType<typeof salesOnlyAlternate>>;
  let tables: string[] = [];
  const checks: Record<string, unknown>[] = [];
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const error = {
    code: 'STATE_CONFLICT',
    message: 'An effective rounding policy is required for this value',
  };
  const snapshot = async () => {
    const state: Record<string, unknown[]> = {};
    for (const table of tables)
      state[table] = (
        await sql`SELECT to_jsonb(t) snapshot_row FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
          pg.database,
        )
      ).rows;
    return state;
  };
  const input = (qty: string) =>
    f.draftInput({
      items: [
        { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '1.0000' },
        { sku_id: f.draftSku.id, unit_id: alternate.id, qty },
      ],
    });
  const create = (qty: string, key = randomUUID()) =>
    f.writer.create(f.cashier, key, input(qty), f.context);
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOnlyFixture(pg.database);
    alternate = await salesOnlyAlternate(f, {
      code: 'FRAKSI-MTR',
      name: 'Fraksi meter sintetis',
      conversion_to_base: '0.33333333',
    });
    const from = new Date(Date.now() + 5000).toISOString();
    const price = await f.service.save(
      f.actor,
      randomUUID(),
      f.itemInput({
        sku_id: f.draftSku.id,
        unit_id: alternate.id,
        selling_price: '10.01',
        minimum_price: '9.00',
        effective_from: from,
        effective_to: null,
      }),
      undefined,
      undefined,
      f.list.id,
    );
    const request = await f.propose(price);
    await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const wait = new Date(from).getTime() - Date.now() + 20;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    tables = (
      await sql<{
        table_name: string;
      }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
        pg.database,
      )
    ).rows.map((r) => r.table_name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'sales_orders',
        'sales_order_items',
        'document_sequences',
        'document_sequence_periods',
        'document_number_allocations',
        'idempotency_keys',
        'audit_logs',
        'outbox_events',
        'inventory_ledger',
        'stock_balances',
        'stock_reservations',
      ]),
    );
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'precision-proof.json'),
          JSON.stringify(
            {
              result: checks.length === 7 ? 'PASS' : 'FAIL',
              expectedChecks: 7,
              checks,
              tableCount: tables.length,
              conversion: '0.33333333',
              sourceChanged: false,
              scope: 'Writer native sintetis; bukan browser atau penerimaan penuh LOCAL024',
            },
            null,
            2,
          ) + '\n',
        );
    } finally {
      await pg?.close();
    }
  });
  it('dependency canonical efektif dan kasir hanya memiliki izin Sales', async () => {
    expect(f.actor.userId).not.toBe(f.checker.userId);
    expect(await f.writer.access.permissions(f.cashier)).toEqual([
      'sales.order.create',
      'sales.order.read',
      'sales.order.update',
    ]);
    const projection = await f.lookup.lookup(f.cashier, { search: 'DRAFT-MTR-DEMO' }, f.context);
    expect(projection.items.find((row) => row.unit_id === alternate.id)).toMatchObject({
      conversion_to_base: '0.33333333',
      reference_price: '10.01',
      price_available: true,
    });
    checks.push({ id: 'DEPENDENCY_READY_SALES_ONLY', result: 'PASS' });
  });
  it.each(['0.0001', '0.0003', '0.3333'])(
    'create dua line menolak qty %s yang inexact; retry tanpa residu',
    async (qty) => {
      const product = (
        await sql<{
          value: string;
          exact: boolean;
        }>`SELECT (${qty}::numeric * 0.33333333::numeric)::text value, (${qty}::numeric * 0.33333333::numeric) = trunc(${qty}::numeric * 0.33333333::numeric,4) exact`.execute(
          pg.database,
        )
      ).rows[0]!;
      expect(product.exact).toBe(false);
      const before = await snapshot(),
        key = randomUUID();
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(create(qty, key)).rejects.toMatchObject(error);
        expect(await snapshot()).toEqual(before);
      }
      checks.push({
        id: 'CREATE_INEXACT_' + qty,
        result: 'PASS',
        rawBase: product.value,
        unchangedTables: tables.length,
        beforeHash: hash(before),
        afterHash: hash(await snapshot()),
        rejectedAttempts: 2,
      });
    },
  );
  it('kontrol eksak memakai faktor pecahan yang sama dan tidak memengaruhi stok', async () => {
    const before = await snapshot(),
      row = await create('10000.0000');
    expect(row).toMatchObject({ status: 'DRAFT', payment_status: 'NOT_STARTED', draft_only: true });
    const detail = await f.reader.detail(f.cashier, row.id);
    expect(detail.items.find((item) => item.unit_id === alternate.id)).toMatchObject({
      qty: '10000.0000',
      conversion_to_base: '0.33333333',
      qty_base: '3333.3333',
    });
    const after = await snapshot();
    for (const table of [
      'inventory_ledger',
      'inventory_postings',
      'stock_balances',
      'stock_reservations',
    ])
      expect(after[table]).toEqual(before[table]);
    checks.push({
      id: 'EXACT_CONTROL_SAME_FACTOR',
      result: 'PASS',
      qty: '10000.0000',
      qtyBase: '3333.3333',
    });
  });
  it('update inexact menjaga draf lama; key dapat dipakai setelah rollback dan replay tetap sama', async () => {
    const row = await create('10000.0000'),
      before = await snapshot(),
      key = randomUUID();
    const invalid = {
      items: row.items.map((item) => ({
        id: item.id,
        sku_id: item.sku_id,
        unit_id: item.unit_id,
        qty: item.unit_id === alternate.id ? '0.0001' : '2.0000',
      })),
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        f.writer.update(f.cashier, key, row.id, 1, invalid, f.context),
      ).rejects.toMatchObject(error);
      expect(await snapshot()).toEqual(before);
    }
    expect(await f.reader.detail(f.cashier, row.id)).toMatchObject({ id: row.id, version_no: 1 });
    const valid = {
      items: row.items.map((item) => ({
        id: item.id,
        sku_id: item.sku_id,
        unit_id: item.unit_id,
        qty: item.unit_id === alternate.id ? '20000.0000' : '2.0000',
      })),
    };
    const updated = await f.writer.update(f.cashier, key, row.id, 1, valid, f.context);
    expect(updated).toMatchObject({ id: row.id, document_no: row.document_no, version_no: 2 });
    const after = await snapshot();
    expect(await f.writer.update(f.cashier, key, row.id, 1, valid, f.context)).toEqual(updated);
    expect(await snapshot()).toEqual(after);
    checks.push({
      id: 'UPDATE_INEXACT_ROLLBACK_RETRY',
      result: 'PASS',
      unchangedTables: tables.length,
      beforeHash: hash(before),
      rejectedAttempts: 2,
      sameNumber: true,
      replayUnchanged: true,
    });
  });
  it('create yang ditolak tidak menghabiskan key; koreksi dan replay menghasilkan satu order', async () => {
    const key = randomUUID(),
      before = await snapshot();
    await expect(create('0.0001', key)).rejects.toMatchObject(error);
    expect(await snapshot()).toEqual(before);
    const row = await create('10000.0000', key),
      after = await snapshot();
    expect(await create('10000.0000', key)).toEqual(row);
    expect(await snapshot()).toEqual(after);
    checks.push({
      id: 'CREATE_CORRECTED_KEY_REPLAY',
      result: 'PASS',
      rejectedTablesUnchanged: tables.length,
      replayUnchanged: true,
    });
  });
});
