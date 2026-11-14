import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { SalesDraftDiscountReadService } from '../../src/modules/sales/sales-draft-discount-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'SB-01/05: kalkulasi canonical DRAFT dalam transaksi nyata',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>;
    let f: Awaited<ReturnType<typeof salesOnlyFixture>>;
    let service: SalesDraftDiscountReadService;
    let input: { order_id: string; expected_order_version: number };
    let tables: string[] = [];
    const checks: string[] = [];
    const snapshot = async () => {
      const result: Record<string, unknown[]> = {};
      for (const table of tables)
        result[table] = (
          await sql`SELECT to_jsonb(t) row_snapshot FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
            pg.database,
          )
        ).rows;
      return result;
    };
    const read = (trx: Transaction<DatabaseSchema>, raw: unknown = input) =>
      service.readWithinTransaction(f.cashier, raw, f.context, trx);
    const readonlyCheck = async (id: string, action: () => Promise<unknown>) => {
      const before = await snapshot();
      await action();
      expect(await snapshot()).toEqual(before);
      checks.push(id);
    };
    const rollback = async (action: (trx: Transaction<DatabaseSchema>) => Promise<unknown>) => {
      const marker = new Error('ROLLBACK_SYNTHETIC_FAULT');
      await expect(
        pg.database.transaction().execute(async (trx) => {
          await action(trx);
          throw marker;
        }),
      ).rejects.toBe(marker);
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesOnlyFixture(pg.database);
      service = new SalesDraftDiscountReadService(f.writer.access, f.runtime);
      const row = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          items: [
            { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '1.0000' },
            { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.0000' },
          ],
        }),
        f.context,
      );
      input = { order_id: row.id, expected_order_version: row.version_no };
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
            join(process.env.LOCAL024_OUTPUT, 'sales-discount-read-proof.json'),
            JSON.stringify(
              {
                checks,
                tables: tables.length,
                scope: 'SALES_BINDING_PART1_CANONICAL_READ',
                usableForSale: false,
                progressPercent: 52.25,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('dua baris tersimpan menghasilkan snapshot exact/stabil dengan versi order, tanpa data minimum/biaya', async () =>
      readonlyCheck('CANONICAL_ORDER_SNAPSHOT', () =>
        pg.database.transaction().execute(async (trx) => {
          const a = await read(trx);
          expect(a).toEqual(await read(trx));
          expect(a).toMatchObject({
            order_id: input.order_id,
            observed_order_version: 1,
            version_binding: 'ORDER_VERSION',
            subtotal: '30.03',
            discount_total: '0.00',
            net_before_tax: '30.03',
            usable_for_sale: false,
            final_authorized_price: null,
          });
          expect(a.lines.map((l) => l.qty)).toEqual(['1.0000', '2.0000']);
          expect(Object.isFrozen(a.lines[0])).toBe(true);
          expect(JSON.stringify(a)).not.toMatch(
            /minimum_price|cost_snapshot|expected_line_version/,
          );
        }),
      ));
    it('versi order berubah membatalkan snapshot lama', async () =>
      readonlyCheck('ORDER_VERSION_REEVALUATION', () =>
        rollback(async (trx) => {
          const a = await read(trx);
          await sql`UPDATE sales_orders SET version_no=version_no+1 WHERE id=${input.order_id}`.execute(
            trx,
          );
          await expect(read(trx)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
          const b = await read(trx, { ...input, expected_order_version: 2 });
          expect(b.calculation_fingerprint).not.toBe(a.calculation_fingerprint);
        }),
      ));
    it.each(['sales.order.read', 'sales.order.update'])(
      '%s DENY terbaru menolak pembacaan',
      async (permission) =>
        readonlyCheck('PERMISSION_' + permission, () =>
          rollback(async (trx) => {
            await sql`UPDATE role_permissions SET effect='DENY' WHERE role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code=${permission})`.execute(
              trx,
            );
            await expect(read(trx)).rejects.toMatchObject({ code: 'FORBIDDEN' });
          }),
        ),
    );
    it('company dan konteks palsu ditolak', async () =>
      readonlyCheck('TENANT_CONTEXT', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            service.readWithinTransaction(
              { ...f.cashier, companyId: randomUUID() },
              input,
              f.context,
              trx,
            ),
          ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
          await expect(
            service.readWithinTransaction(
              f.cashier,
              input,
              { ...f.context, warehouse_id: randomUUID() },
              trx,
            ),
          ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
        }),
      ));
    it('DRAFT lama tanpa marker dan order hilang ditolak', async () =>
      readonlyCheck('RESOURCE_PROFILE', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            read(trx, { order_id: f.second, expected_order_version: 1 }),
          ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
          await expect(
            read(trx, { order_id: randomUUID(), expected_order_version: 1 }),
          ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
        }),
      ));
    it('runtime default tetap tertutup', async () =>
      readonlyCheck('DEFAULT_UNAVAILABLE', () =>
        pg.database.transaction().execute(async (trx) => {
          await expect(
            new SalesDraftDiscountReadService(f.writer.access).readWithinTransaction(
              f.cashier,
              input,
              f.context,
              trx,
            ),
          ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
        }),
      ));
    it('subtotal yang tidak cocok tidak diam-diam dihitung ulang sebagai kebenaran', async () =>
      readonlyCheck('STORED_SUBTOTAL_MISMATCH', () =>
        rollback(async (trx) => {
          await sql`UPDATE sales_orders SET subtotal=subtotal+0.01,grand_total=grand_total+0.01 WHERE id=${input.order_id}`.execute(
            trx,
          );
          await expect(read(trx)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        }),
      ));
    it.each(['discount', 'fee'])(
      'komponen %s positif belum diaktifkan pada profil writer LOCAL024',
      async (kind) =>
        readonlyCheck('PROFILE_' + kind, () =>
          rollback(async (trx) => {
            if (kind === 'discount')
              await sql`UPDATE sales_order_items SET discount_amount=0.01 WHERE sales_order_id=${input.order_id} AND line_no=1`.execute(
                trx,
              );
            else
              await sql`UPDATE sales_orders SET fee_total=0.01,grand_total=grand_total+0.01 WHERE id=${input.order_id}`.execute(
                trx,
              );
            await expect(read(trx)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
          }),
        ),
    );
    it('shared lock menjaga snapshot selama transaksi pemanggil', async () =>
      readonlyCheck('SHARED_LOCK', () =>
        pg.database.transaction().execute(async (trx) => {
          await read(trx);
          await expect(
            pg.database.transaction().execute(async (other) => {
              await sql`SET LOCAL lock_timeout='100ms'`.execute(other);
              await sql`UPDATE sales_orders SET version_no=version_no+1 WHERE id=${input.order_id}`.execute(
                other,
              );
            }),
          ).rejects.toMatchObject({ code: '55P03' });
        }),
      ));
    it('caller tidak dapat memasukkan diskon/harga/versi line ke pembaca', async () =>
      readonlyCheck('STRICT_INPUT', () =>
        pg.database.transaction().execute(async (trx) => {
          for (const extra of [
            { invoice_discount_amount: '1.00' },
            { selling_price: '0.01' },
            { expected_line_version: 1 },
          ])
            await expect(read(trx, { ...input, ...extra })).rejects.toMatchObject({
              name: 'ZodError',
            });
        }),
      ));
  },
);
