import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { customerFixture } from '../helpers/customer.fixture.js';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'LOCAL025-P5 PRD-SAL003/004 CASH pelanggan canonical',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesRegisteredCashFixture>>,
      tables: string[] = [];
    const checks: string[] = [];
    const snap = async () => {
      const result: Record<string, unknown[]> = {};
      for (const t of tables)
        result[t] = (
          await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
            f.db,
          )
        ).rows;
      return result;
    };
    const draft = (customer = f.customer.id, extra: Record<string, unknown> = {}) =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ customer_id: customer, ...extra }),
        f.context,
      );
    const confirm = (id: string, version = 1, key = randomUUID()) =>
      f.deliveryConfirm.confirm(f.cashier, key, id, { expected_version: version }, f.context);
    const reject = async (work: () => Promise<unknown>, code: string) => {
      const before = await snap();
      await expect(work()).rejects.toMatchObject({ code });
      expect(await snap()).toEqual(before);
    };
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesRegisteredCashFixture(pg.database);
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
            join(process.env.LOCAL024_OUTPUT, 'sales-registered-cash-native-proof.json'),
            JSON.stringify(
              {
                result: checks.length === 14 ? 'PASS' : 'FAIL',
                checks,
                tables: tables.length,
                syntheticOnly: true,
              },
              null,
              2,
            ),
          );
      } finally {
        await pg?.close();
      }
    });
    it('01 CASH profil kredit tidak diperlukan; tanpa grant master; ledger tetap', async () => {
      expect(await f.writer.access.hasPermission(f.cashier, 'master.customer.read')).toBe(false);
      expect(await f.writer.access.hasPermission(f.cashier, 'master.price_list.read')).toBe(false);
      const o = await draft();
      expect(o.grand_total).toBe('11.00');
      const before = await snap();
      expect(await confirm(o.id)).toMatchObject({
        customer_id: f.customer.id,
        status: 'CONFIRMED',
        payment_status: 'NOT_STARTED',
        reservation_ids: [],
      });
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
      checks.push('CASH_NO_CREDIT_PROFILE_OR_MASTER_GRANTS_NO_FINANCIAL_EFFECT');
    });
    it('02 harga contract, segmen, cabang dan global memakai resolver canonical', async () => {
      await f.activatePrices();
      for (const [customer, amount, tier] of [
        [f.customer.id, '10.00', 'CONTRACT'],
        [f.segmentCustomer.id, '12.00', 'CUSTOMER_SEGMENT'],
        [f.branchCustomer.id, '13.00', 'BRANCH_OVERRIDE'],
      ] as const) {
        const o = await draft(customer);
        expect(o.grand_total).toBe(amount);
        const row = (
          await sql<{
            after_json: { lines: { lineage: { quote: { tier: string } } }[] };
          }>`SELECT after_json FROM audit_logs WHERE company_id=${f.company} AND entity_id=${o.id} AND action='sales.order.created' ORDER BY created_at DESC LIMIT 1`.execute(
            f.db,
          )
        ).rows[0];
        expect(row?.after_json.lines[0]?.lineage.quote.tier).toBe(tier);
        expect(await confirm(o.id)).toMatchObject({ status: 'CONFIRMED', grand_total: amount });
      }
      checks.push('CANONICAL_CUSTOMER_CONTRACT_SEGMENT_BRANCH_PRECEDENCE');
    }, 15000);
    it('03 pelanggan perusahaan lain ditolak tanpa efek', async () => {
      const foreign = await customerFixture(f.db);
      const c = await foreign.service.saveCustomer(foreign.actor, randomUUID(), foreign.input());
      await reject(() => draft(c.id), 'RESOURCE_NOT_FOUND');
      checks.push('CROSS_COMPANY_CUSTOMER_CLOSED');
    });
    it('04 customer nonaktif ditolak; pemilihan ulang customer lama tetap tersedia', async () => {
      const o = await draft();
      await sql`UPDATE customers SET active=false,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      await reject(() => confirm(o.id), 'RESOURCE_NOT_FOUND');
      expect(
        await f.options.options(f.cashier, o.id, { q: 'Pelanggan' }, f.context),
      ).not.toContainEqual(expect.objectContaining({ id: f.customer.id }));
      await sql`UPDATE customers SET active=true,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      checks.push('INACTIVE_CUSTOMER_DENIED_CAN_RESELECT');
    });
    it('05 tipe nonaktif ditolak tanpa efek', async () => {
      const o = await draft(f.branchCustomer.id);
      await sql`UPDATE customer_types SET active=false,version_no=version_no+1 WHERE id=${f.otherType.id}`.execute(
        f.db,
      );
      await reject(() => confirm(o.id), 'RESOURCE_NOT_FOUND');
      await sql`UPDATE customer_types SET active=true,version_no=version_no+1 WHERE id=${f.otherType.id}`.execute(
        f.db,
      );
      checks.push('INACTIVE_CUSTOMER_TYPE_DENIED');
    });
    it('06 perubahan versi meminta tinjau/hitung ulang lalu konfirmasi', async () => {
      const o = await draft();
      await sql`UPDATE customers SET name=name||' v2',version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      await reject(() => confirm(o.id), 'VERSION_CONFLICT');
      const revised = await f.writer.update(
        f.cashier,
        randomUUID(),
        o.id,
        1,
        { customer_id: f.customer.id },
        f.context,
      );
      expect(revised.version_no).toBe(2);
      expect(await confirm(o.id, 2)).toMatchObject({ version_no: 3, status: 'CONFIRMED' });
      checks.push('CUSTOMER_VERSION_REVIEW_EXPLICIT_RECALC');
    });
    it('07 ganti customer menghitung ulang harga dan binding', async () => {
      const o = await draft();
      const revised = await f.writer.update(
        f.cashier,
        randomUUID(),
        o.id,
        1,
        { customer_id: f.segmentCustomer.id },
        f.context,
      );
      expect(revised).toMatchObject({
        grand_total: '12.00',
        version_no: 2,
      });
      expect(await confirm(o.id, 2)).toMatchObject({ customer_id: f.segmentCustomer.id });
      checks.push('CUSTOMER_PATCH_REPRICE_ATOMIC');
    });
    it('08 harga manual pelanggan dengan checker independen bila di bawah minimum', async () => {
      for (const price of ['8.50', '7.00']) {
        const o = await draft();
        const proposal = await f.manual.prepare(
          f.cashier,
          randomUUID(),
          {
            order_id: o.id,
            expected_order_version: 1,
            lines: o.items.map((l) => ({
              line_id: l.id,
              price_override: price,
              line_discount_amount: '0.00',
              reason_code_id: f.manualReason,
              note: 'Manual pelanggan sintetis',
              attachment_ids: [],
            })),
            invoice_discount_amount: '0.00',
          },
          f.context,
        );
        if (proposal.approval_required) {
          const req = await f.manual.requestApproval(
            f.cashier,
            randomUUID(),
            proposal.id,
            f.requests,
          );
          await f.actions.record(f.checker, req.id, randomUUID(), {
            action: 'APPROVE',
            expectedVersion: 1,
          });
        } else await f.manual.apply(f.cashier, randomUUID(), proposal.id);
        expect(proposal.approval_required).toBe(price === '7.00');
        expect(await confirm(o.id, 2)).toMatchObject({
          manual_price_applied: true,
          status: 'CONFIRMED',
        });
      }
      checks.push('CUSTOMER_MANUAL_CANONICAL_INDEPENDENT_BELOW_MINIMUM');
    });
    it('09 delivery cancel masih bisa melepas stok setelah customer nonaktif; replay receipt utuh', async () => {
      const policy = await f.policy.create(
        f.actor,
        randomUUID(),
        f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() }),
      );
      await f.activateReservationPolicy(policy);
      const wait = new Date(policy.effective_from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      const o = await draft(f.customer.id, { fulfillment_type: 'DELIVERY' }),
        key = randomUUID(),
        receipt = await confirm(o.id, 1, key);
      expect((receipt as { reservation_ids: string[] }).reservation_ids).toHaveLength(1);
      await sql`UPDATE customers SET active=false,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      const before = await snap();
      expect(await confirm(o.id, 1, key)).toEqual(receipt);
      expect(await snap()).toEqual(before);
      expect(
        await f.cancel.cancel(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: 2, reason_code_id: f.cancelReason, note: 'Lepas manual sintetis' },
          f.context,
        ),
      ).toMatchObject({ status: 'CANCELLED' });
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${o.id} AND status='ACTIVE'`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      await sql`UPDATE customers SET active=true,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      checks.push('CUSTOMER_INACTIVE_REPLAY_AND_RELEASE_SAFE');
    }, 10000);
    it('10 stale version, salah scope, izin DENY dan replay payload berubah tanpa efek', async () => {
      const o = await draft();
      await reject(() => confirm(o.id, 2), 'VERSION_CONFLICT');
      await reject(
        () =>
          f.deliveryConfirm.confirm(
            f.cashier,
            randomUUID(),
            o.id,
            { expected_version: 1 },
            { ...f.context, counter_id: randomUUID() },
          ),
        'AUTHENTICATION_REQUIRED',
      );
      const role = await f.newDenyRole('sales.order.confirm'),
        actor = await f.newManualActor([f.cashierRole, role]);
      await reject(
        () =>
          f.deliveryConfirm.confirm(actor, randomUUID(), o.id, { expected_version: 1 }, f.context),
        'FORBIDDEN',
      );
      const key = randomUUID();
      await confirm(o.id, 1, key);
      await reject(() => confirm(o.id, 2, key), 'IDEMPOTENCY_CONFLICT');
      checks.push('DENY_SCOPE_VERSION_REPLAY_CHANGED_BODY');
    });
    it('11 kegagalan outbox membatalkan seluruh tabel lalu retry hanya sekali', async () => {
      const o = await draft(),
        key = randomUUID(),
        before = await snap();
      const spy = vi
        .spyOn(f.outbox, 'append')
        .mockRejectedValueOnce(new Error('fault sintetis P5'));
      try {
        await expect(confirm(o.id, 1, key)).rejects.toThrow('fault sintetis P5');
        expect(await snap()).toEqual(before);
      } finally {
        spy.mockRestore();
      }
      const receipt = await confirm(o.id, 1, key),
        after = await snap();
      expect(await confirm(o.id, 1, key)).toEqual(receipt);
      expect(await snap()).toEqual(after);
      checks.push('ALL_TABLES_ROLLBACK_AND_EXACT_REPLAY');
    });
    it('12 database menolak konfirmasi customer tanpa witness canonical', async () => {
      const o = await draft(),
        before = await snap();
      await expect(
        sql`UPDATE sales_orders SET status='CONFIRMED',version_no=2,updated_by=${f.cashier.userId} WHERE id=${o.id}`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await snap()).toEqual(before);
      checks.push('RAW_DATABASE_WITNESS_GUARD');
    });
    it('13 kredit tetap ditutup; pilihan pelanggan tidak membocorkan data dan scope', async () => {
      const o = await draft(f.customer.id, { settlement_intent: 'CREDIT' });
      await reject(() => confirm(o.id), 'DEPENDENCY_UNAVAILABLE');
      const rows = await f.options.options(f.cashier, o.id, { q: 'Pelanggan' }, f.context);
      expect(rows.length).toBeGreaterThan(0);
      for (const c of rows) expect(Object.keys(c).sort()).toEqual(['customer_no', 'id', 'name']);
      expect(rows.length).toBeLessThanOrEqual(25);
      expect(await f.options.options(f.cashier, o.id, { q: '%_' }, f.context)).toEqual([]);
      checks.push('CREDIT_CLOSED_CUSTOMER_OPTIONS_MINIMAL_LITERAL_SEARCH');
    });
    it('14 dua kandidat segmen setara ditolak; tidak memakai priority untuk menebak', async () => {
      const type = await f.customerService.saveType(f.actor, randomUUID(), {
        code: 'AMBIGUOUS_CASH',
        name: 'Segmen ambigu sintetis',
      });
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ customer_type_id: type.id }),
      );
      const from = new Date(Date.now() + 5000).toISOString();
      for (const priority of [10, 100]) {
        const list = await f.service.save(
          f.actor,
          randomUUID(),
          f.listInput({
            customer_type_id: type.id,
            priority,
            effective_from: from,
            effective_to: null,
          }),
        );
        const item = await f.service.save(
          f.actor,
          randomUUID(),
          f.itemInput({
            sku_id: f.draftSku.id,
            unit_id: f.draftUnit.id,
            selling_price: '11.50',
            minimum_price: '9.00',
            effective_from: from,
            effective_to: null,
          }),
          undefined,
          undefined,
          list.id,
        );
        const req = await f.propose(item);
        await f.actions.record(f.checker, req.id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        });
      }
      const wait = new Date(from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      await reject(() => draft(customer.id), 'STATE_CONFLICT');
      checks.push('AMBIGUOUS_CANONICAL_CANDIDATES_CLOSED');
    }, 15000);
  },
);
