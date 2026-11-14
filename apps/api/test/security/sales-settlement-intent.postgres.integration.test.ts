import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'L025-CRD-01 intent tersimpan tanpa aktivasi kredit',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesConfirmManualFixture>>,
      tables: string[] = [];
    const checks: string[] = [];
    const snap = async () => {
      const r: Record<string, unknown[]> = {};
      for (const t of tables)
        r[t] = (
          await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
            f.db,
          )
        ).rows;
      return r;
    };
    const create = (changes: Record<string, unknown> = {}) =>
      f.writer.create(f.cashier, randomUUID(), f.draftInput(changes), f.context);
    const update = (id: string, version: number, value: string, key = randomUUID()) =>
      f.writer.update(f.cashier, key, id, version, { settlement_intent: value }, f.context);
    const confirm = (id: string, version = 1) =>
      f.confirm.confirm(f.cashier, randomUUID(), id, { expected_version: version }, f.context);
    const reject = async (work: () => Promise<unknown>, code: string) => {
      const before = await snap();
      await expect(work()).rejects.toMatchObject({ code });
      expect(await snap()).toEqual(before);
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesConfirmManualFixture(pg.database);
      tables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          f.db,
        )
      ).rows.map((r) => r.table_name);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-settlement-intent-proof.json'),
            JSON.stringify(
              {
                result: checks.length === 10 ? 'PASS' : 'FAIL',
                checks,
                tables: tables.length,
                migrations: 42,
                creditEnabled: false,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('01 tanpa nilai tidak menjadi CASH dan confirm gagal tanpa efek', async () => {
      const o = await create({ settlement_intent: undefined });
      expect(o.settlement_intent).toBeNull();
      expect((await f.reader.detail(f.cashier, o.id)).settlement_intent).toBeNull();
      await reject(() => confirm(o.id), 'VALIDATION_FAILED');
      checks.push('NULL_NOT_DEFAULTED_CONFIRM_NO_EFFECT');
    });
    it('02 CASH eksplisit dibaca dan terikat witness tanpa pembayaran', async () => {
      const o = await create();
      expect(o.settlement_intent).toBe('CASH');
      const before = await snap();
      expect(await confirm(o.id)).toMatchObject({
        status: 'CONFIRMED',
        settlement_intent: 'CASH',
        payment_status: 'NOT_STARTED',
      });
      const row = (
        await sql<{
          intent: string;
        }>`SELECT snapshot_json->>'settlement_intent' intent FROM sales_order_confirmations WHERE sales_order_id=${o.id}`.execute(
          f.db,
        )
      ).rows[0];
      expect(row?.intent).toBe('CASH');
      const after = await snap();
      for (const t of tables.filter(
        (t) =>
          ![
            'sales_orders',
            'sales_order_confirmations',
            'audit_logs',
            'outbox_events',
            'idempotency_keys',
          ].includes(t),
      ))
        expect(after[t]).toEqual(before[t]);
      checks.push('CASH_WITNESS_NOT_MONEY_ALL_OTHER_TABLES_UNCHANGED');
    });
    it('03 CREDIT walk-in tersimpan tetapi tidak boleh dikonfirmasi', async () => {
      const o = await create({ settlement_intent: 'CREDIT' });
      expect(o.settlement_intent).toBe('CREDIT');
      await reject(() => confirm(o.id), 'VALIDATION_FAILED');
      checks.push('WALKIN_CREDIT_REQUIRES_CUSTOMER_NO_EFFECT');
    });
    it('04 pelanggan teridentifikasi tidak menggantikan profil/exposure canonical', async () => {
      const o = await f.writer.create(
        f.actor,
        randomUUID(),
        f.draftInput({ settlement_intent: 'CREDIT', customer_id: f.customer.id }),
        f.context,
      );
      await reject(() => confirm(o.id), 'DEPENDENCY_UNAVAILABLE');
      checks.push('IDENTIFIED_CREDIT_DEPENDENCIES_CLOSED_NO_ZERO_EXPOSURE');
    });
    it('05 perubahan intent menyimpan versi/audit/outbox dan receipt replay tepat', async () => {
      const o = await create({ settlement_intent: 'CREDIT' }),
        key = randomUUID(),
        r = await update(o.id, 1, 'CASH', key);
      expect(r).toMatchObject({ settlement_intent: 'CASH', version_no: 2 });
      const before = await snap();
      expect(await update(o.id, 1, 'CASH', key)).toEqual(r);
      expect(await snap()).toEqual(before);
      expect(
        (
          await sql`SELECT id FROM outbox_events WHERE aggregate_id=${o.id} AND event_type='sales.order.updated'`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(1);
      await reject(() => update(o.id, 1, 'CREDIT', key), 'IDEMPOTENCY_CONFLICT');
      await reject(() => update(o.id, 1, 'CREDIT'), 'VERSION_CONFLICT');
      expect(await confirm(o.id, 2)).toMatchObject({ settlement_intent: 'CASH', version_no: 3 });
      checks.push('INTENT_VERSION_AUDIT_OUTBOX_REPLAY_CONFLICT');
    });
    it('06 enum salah/NULL/field uang ditolak sebelum efek', async () => {
      const o = await create();
      for (const value of ['cash', 'DEPOSIT', '', null]) {
        const before = await snap();
        await expect(
          f.writer.update(
            f.cashier,
            randomUUID(),
            o.id,
            1,
            { settlement_intent: value },
            f.context,
          ),
        ).rejects.toThrow();
        expect(await snap()).toEqual(before);
      }
      const before = await snap();
      await expect(
        f.writer.update(
          f.cashier,
          randomUUID(),
          o.id,
          1,
          { settlement_intent: 'CASH', payment_status: 'PAID' },
          f.context,
        ),
      ).rejects.toThrow();
      expect(await snap()).toEqual(before);
      checks.push('STRICT_ENUM_AND_NO_FINANCIAL_FIELD');
    });
    it('07 DENY update, scope salah dan sesi epoch lama tetap menolak', async () => {
      const o = await create();
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.update')`.execute(
        f.db,
      );
      try {
        await reject(() => update(o.id, 1, 'CREDIT'), 'FORBIDDEN');
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.update')`.execute(
          f.db,
        );
      }
      await reject(
        () =>
          f.writer.update(
            { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
            randomUUID(),
            o.id,
            1,
            { settlement_intent: 'CREDIT' },
            f.context,
          ),
        'AUTHENTICATION_REQUIRED',
      );
      await reject(
        () =>
          f.writer.update(
            f.cashier,
            randomUUID(),
            o.id,
            1,
            { settlement_intent: 'CREDIT' },
            { ...f.context, warehouse_id: randomUUID() },
          ),
        'AUTHENTICATION_REQUIRED',
      );
      checks.push('UPDATE_DENY_SCOPE_SESSION_NO_EFFECT');
    });
    it('08 outbox fault rollback seluruh tabel, concurrent retry satu hasil', async () => {
      const o = await create(),
        key = randomUUID(),
        before = await snap(),
        fault = vi.spyOn(f.outbox, 'append').mockRejectedValueOnce(Error('intent outbox fault'));
      try {
        await expect(update(o.id, 1, 'CREDIT', key)).rejects.toThrow('intent outbox fault');
        expect(await snap()).toEqual(before);
      } finally {
        fault.mockRestore();
      }
      const results = await Promise.all([
        update(o.id, 1, 'CREDIT', key),
        update(o.id, 1, 'CREDIT', key),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0].version_no).toBe(2);
      checks.push('ATOMIC_INTENT_ROLLBACK_CONCURRENT_REPLAY');
    });
    it('09 perubahan intent menghitung ulang draf, histori manual tetap dan perlu aplikasi baru', async () => {
      const x = await f.applied(),
        history = (
          await sql`SELECT to_jsonb(a) row FROM sales_manual_price_applications a WHERE sales_order_id=${x.order.id}`.execute(
            f.db,
          )
        ).rows;
      expect(await update(x.order.id, 2, 'CREDIT')).toMatchObject({
        version_no: 3,
        settlement_intent: 'CREDIT',
      });
      await reject(() => confirm(x.order.id, 3), 'VALIDATION_FAILED');
      expect(
        (
          await sql<{
            selling_price: string;
          }>`SELECT selling_price FROM sales_order_items WHERE sales_order_id=${x.order.id}`.execute(
            f.db,
          )
        ).rows[0]!.selling_price,
      ).toBe('10.01');
      expect(await update(x.order.id, 3, 'CASH')).toMatchObject({ version_no: 4 });
      const p = await f.manual.prepare(
        f.cashier,
        randomUUID(),
        { ...x.input, expected_order_version: 4 },
        f.context,
      );
      await f.manual.apply(f.cashier, randomUUID(), p.id);
      expect(await confirm(x.order.id, 5)).toMatchObject({
        version_no: 6,
        manual_price_applied: true,
        settlement_intent: 'CASH',
      });
      expect(
        (
          await sql`SELECT to_jsonb(a) row FROM sales_manual_price_applications a WHERE sales_order_id=${x.order.id} AND proposal_id=${x.proposal.id}`.execute(
            f.db,
          )
        ).rows,
      ).toEqual(history);
      checks.push('INTENT_CHANGE_REPRICE_REAPPLY_IMMUTABLE_HISTORY');
    });
    it('10 intent order CONFIRMED tidak dapat diubah lewat PATCH maupun SQL', async () => {
      const o = await create();
      await confirm(o.id);
      await reject(() => update(o.id, 2, 'CREDIT'), 'STATE_CONFLICT');
      const before = await snap();
      await expect(
        sql`UPDATE sales_orders SET settlement_intent='CREDIT' WHERE id=${o.id}`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await snap()).toEqual(before);
      checks.push('CONFIRMED_INTENT_IMMUTABLE');
    });
  },
);
