import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import { InventoryReadService } from '../../src/modules/inventory/inventory-read.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)(
  'L025-RSV-01/02 AC-CMD02 delivery reserve dan cancel',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesReservationFixture>>,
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
    const reject = async (work: () => Promise<unknown>, code: string) => {
      const before = await snap();
      await expect(work()).rejects.toMatchObject({ code });
      expect(await snap()).toEqual(before);
    };
    const draft = async (qtys = ['1.0000']) =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          fulfillment_type: 'DELIVERY',
          items: qtys.map((qty) => ({ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty })),
        }),
        f.context,
      );
    const confirm = (id: string, version = 1, key = randomUUID()) =>
      f.deliveryConfirm.confirm(
        f.cashier,
        key,
        id,
        { expected_version: version, reservation_policy: 'ON_CONFIRM' },
        f.context,
      );
    const cancel = (
      id: string,
      version: number,
      key = randomUUID(),
      extra: Record<string, unknown> = {},
    ) =>
      f.cancel.cancel(
        f.cashier,
        key,
        id,
        {
          expected_version: version,
          reason_code_id: f.cancelReason,
          note: 'Pembatalan sintetis eksplisit',
          ...extra,
        },
        f.context,
      );
    const balance = async () =>
      (
        await sql<{
          qty_balance: string;
          reserved_qty: string;
          available_qty: string;
        }>`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
          f.db,
        )
      ).rows[0]!;
    const activeRows = async (id: string) =>
      (
        await sql`SELECT * FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${id} AND status IN('ACTIVE','PARTIAL')`.execute(
          f.db,
        )
      ).rows;
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesReservationFixture(pg.database);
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
            join(process.env.LOCAL024_OUTPUT, 'sales-delivery-reservation-proof.json'),
            JSON.stringify(
              {
                result: checks.length === 16 ? 'PASS' : 'FAIL',
                checks,
                tables: tables.length,
                expiryMode: 'MANUAL_RELEASE',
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
    it('01 tanpa config aktif menolak delivery tanpa efek; pickup tetap tanpa reserve', async () => {
      const x = await draft();
      await reject(() => confirm(x.id), 'DEPENDENCY_UNAVAILABLE');
      const pickup = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      expect(
        await f.deliveryConfirm.confirm(
          f.cashier,
          randomUUID(),
          pickup.id,
          { expected_version: 1 },
          f.context,
        ),
      ).toMatchObject({ status: 'CONFIRMED', reservation_ids: [] });
      checks.push('NO_CONFIG_FAIL_CLOSED_PICKUP_REGRESSION');
    });
    it('02 config canonical independen ON_CONFIRM manual release efektif', async () => {
      const row = await f.policy.create(
        f.actor,
        randomUUID(),
        f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() }),
      );
      const result = await f.activateReservationPolicy(row);
      const wait = new Date(result.row.effective_from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      expect(await f.resolveReservationPolicy()).toMatchObject({
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
      });
      checks.push('CANONICAL_EFFECTIVE_POLICY_MANUAL_RELEASE');
    }, 10000);
    it('03 setiap baris delivery dicadangkan atomik; on hand dan ledger tetap', async () => {
      const x = await draft(['1.0000', '2.0000']),
        before = await snap(),
        key = randomUUID();
      const receipt = await confirm(x.id, 1, key);
      expect(receipt).toMatchObject({
        status: 'CONFIRMED',
        version_no: 2,
        reservation_policy: 'ON_CONFIRM',
      });
      const rows = await activeRows(x.id);
      expect(rows).toHaveLength(2);
      for (const l of x.items)
        expect(rows).toContainEqual(
          expect.objectContaining({
            sales_order_item_id: l.id,
            quantity_reserved_base: l.qty,
            expires_at: null,
            stock_transfer_id: null,
            source_type: 'SALES_ORDER',
          }),
        );
      expect(await balance()).toMatchObject({
        qty_balance: '10.0000',
        reserved_qty: '3.0000',
        available_qty: '7.0000',
      });
      const after = await snap();
      expect(after.inventory_ledger).toEqual(before.inventory_ledger);
      expect(after.inventory_postings).toEqual(before.inventory_postings);
      expect(await confirm(x.id, 1, key)).toEqual(receipt);
      expect(await snap()).toEqual(after);
      await reject(() => confirm(x.id, 2, key), 'IDEMPOTENCY_CONFLICT');
      await cancel(x.id, 2);
      expect(await balance()).toMatchObject({ reserved_qty: '0.0000', available_qty: '10.0000' });
      checks.push('PER_LINE_RESERVE_AGGREGATE_CACHE_LEDGER_UNCHANGED_EXACT_REPLAY');
    });
    it('04 jumlah gabungan SKU/lokasi melampaui stok ditolak tanpa reservasi parsial', async () => {
      const x = await draft(['6.0000', '6.0000']);
      await reject(() => confirm(x.id), 'INSUFFICIENT_STOCK');
      expect(await activeRows(x.id)).toHaveLength(0);
      checks.push('AGGREGATE_INSUFFICIENT_STOCK_ATOMIC');
    });
    it('05 batas versi, scope, epoch dan DENY confirmation tanpa efek', async () => {
      const x = await draft();
      await reject(() => confirm(x.id, 2), 'VERSION_CONFLICT');
      await reject(
        () =>
          f.deliveryConfirm.confirm(
            { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
            randomUUID(),
            x.id,
            { expected_version: 1 },
            f.context,
          ),
        'AUTHENTICATION_REQUIRED',
      );
      await reject(
        () =>
          f.deliveryConfirm.confirm(
            f.cashier,
            randomUUID(),
            x.id,
            { expected_version: 1 },
            { ...f.context, warehouse_id: randomUUID() },
          ),
        'AUTHENTICATION_REQUIRED',
      );
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.confirm')`.execute(
        f.db,
      );
      try {
        await reject(() => confirm(x.id), 'FORBIDDEN');
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.confirm')`.execute(
          f.db,
        );
      }
      checks.push('VERSION_SCOPE_CURRENT_SESSION_DENY_NO_EFFECT');
    });
    it('06 kegagalan outbox sesudah reserve membatalkan seluruh perubahan', async () => {
      const x = await draft(),
        before = await snap();
      const fault = vi
        .spyOn(f.outbox, 'append')
        .mockRejectedValueOnce(new Error('LOCAL025 synthetic outbox fault'));
      try {
        await expect(confirm(x.id)).rejects.toThrow('LOCAL025 synthetic outbox fault');
      } finally {
        fault.mockRestore();
      }
      expect(await snap()).toEqual(before);
      checks.push('ROLLBACK_AFTER_RESERVATION_BEFORE_COMMIT');
    });
    it('07 pembatalan butuh alasan aktif dan catatan serta versi terbaru', async () => {
      const x = await draft();
      await confirm(x.id);
      await reject(() => cancel(x.id, 1), 'VERSION_CONFLICT');
      await reject(
        () => cancel(x.id, 2, randomUUID(), { reason_code_id: randomUUID() }),
        'VALIDATION_FAILED',
      );
      await reject(() => cancel(x.id, 2, randomUUID(), { note: '' }), 'VALIDATION_FAILED');
      await cancel(x.id, 2);
      checks.push('CANCEL_REASON_NOTE_VERSION_REQUIRED');
    });
    it('08 pembatalan melepas hanya reservasi order sendiri; replay tidak menggandakan efek', async () => {
      const a = await draft(['2.0000']),
        b = await draft(['3.0000']);
      await confirm(a.id);
      await confirm(b.id);
      const key = randomUUID(),
        ledger = (await snap()).inventory_ledger,
        receipt = await cancel(a.id, 2, key);
      expect(receipt).toMatchObject({ status: 'CANCELLED', version_no: 3 });
      expect(await activeRows(a.id)).toHaveLength(0);
      expect(await activeRows(b.id)).toHaveLength(1);
      expect(await balance()).toMatchObject({ reserved_qty: '3.0000', available_qty: '7.0000' });
      const after = await snap();
      expect(await cancel(a.id, 2, key)).toEqual(receipt);
      expect(await snap()).toEqual(after);
      expect(after.inventory_ledger).toEqual(ledger);
      await reject(() => cancel(a.id, 3, key), 'IDEMPOTENCY_CONFLICT');
      await reject(() => cancel(a.id, 3), 'STATE_CONFLICT');
      await reject(
        () =>
          sql`UPDATE stock_reservations SET status='ACTIVE',version_no=version_no+1 WHERE sales_order_id=${a.id}`.execute(
            f.db,
          ),
        '23514',
      );
      await cancel(b.id, 2);
      checks.push('CANCEL_OWN_ONLY_HISTORY_IMMUTABLE_REPLAY');
    });
    it('09 kegagalan outbox sesudah release mengembalikan reservation/cache/header bersama', async () => {
      const x = await draft();
      await confirm(x.id);
      const before = await snap();
      const fault = vi
        .spyOn(f.outbox, 'append')
        .mockRejectedValueOnce(new Error('LOCAL025 synthetic cancellation fault'));
      try {
        await expect(cancel(x.id, 2)).rejects.toThrow('LOCAL025 synthetic cancellation fault');
      } finally {
        fault.mockRestore();
      }
      expect(await snap()).toEqual(before);
      await cancel(x.id, 2);
      checks.push('ROLLBACK_AFTER_RELEASE_BEFORE_COMMIT');
    });
    it('10 dua pesanan bersamaan tidak dapat menjual stok yang sama berlebih', async () => {
      const a = await draft(['6.0000']),
        b = await draft(['6.0000']);
      const r = await Promise.allSettled([confirm(a.id), confirm(b.id)]);
      expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(r.filter((x) => x.status === 'rejected')).toHaveLength(1);
      expect(await balance()).toMatchObject({ reserved_qty: '6.0000', available_qty: '4.0000' });
      const winner = r[0].status === 'fulfilled' ? a : b;
      await cancel(winner.id, 2);
      checks.push('CONCURRENT_ORDERS_NO_OVERSUBSCRIPTION');
    });
    it('11 cancel DENY dan stale session juga menolak replay yang pernah berhasil', async () => {
      const x = await draft(),
        key = randomUUID();
      await cancel(x.id, 1, key);
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.cancel')`.execute(
        f.db,
      );
      try {
        await reject(() => cancel(x.id, 1, key), 'FORBIDDEN');
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.cancel')`.execute(
          f.db,
        );
      }
      await reject(
        () =>
          f.cancel.cancel(
            { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
            key,
            x.id,
            {
              expected_version: 1,
              reason_code_id: f.cancelReason,
              note: 'Pembatalan sintetis eksplisit',
            },
            f.context,
          ),
        'AUTHENTICATION_REQUIRED',
      );
      checks.push('CURRENT_CANCEL_AUTHORITY_INCLUDING_REPLAY');
    });
    it('11b harga manual dan bawah minimum canonical berlaku juga pada delivery', async () => {
      for (const price of ['9.50', '8.00']) {
        const order = await draft();
        const proposal = await f.manual.prepare(
          f.cashier,
          randomUUID(),
          {
            order_id: order.id,
            expected_order_version: 1,
            lines: order.items.map((l) => ({
              line_id: l.id,
              price_override: price,
              line_discount_amount: '0.00',
              reason_code_id: f.manualReason,
              note: 'Harga delivery sintetis',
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
        const r = await confirm(order.id, 2);
        expect(r).toMatchObject({ manual_price_applied: true, status: 'CONFIRMED', version_no: 3 });
        expect(await activeRows(order.id)).toHaveLength(1);
        await cancel(order.id, 3);
      }
      checks.push('MANUAL_AND_BELOW_MINIMUM_DELIVERY_CANONICAL');
    });
    it('11c pengajuan manual pending menghalangi cancel sampai checker menyelesaikannya', async () => {
      const x = await f.applied({ price: '8.00', prepareOnly: true });
      const req = await f.manual.requestApproval(
        f.cashier,
        randomUUID(),
        x.proposal.id,
        f.requests,
      );
      await reject(() => cancel(x.order.id, 1), 'STATE_CONFLICT');
      await f.actions.record(f.checker, req.id, randomUUID(), {
        action: 'REJECT',
        expectedVersion: 1,
        comment: 'Penolakan fixture sebelum pembatalan',
      });
      await cancel(x.order.id, 1);
      checks.push('PENDING_MANUAL_APPROVAL_MUST_BE_RESOLVED');
    });
    it('11d inventory read menampilkan sumber Sales dalam scope yang sama', async () => {
      const x = await draft();
      await confirm(x.id);
      const reader = new InventoryReadService(f.db, f.writer.access);
      const list = await reader.reservations(f.cashier, {
        pageSize: 100,
        warehouseId: f.context.warehouse_id,
        q: x.document_no,
        status: 'ACTIVE',
      });
      expect(list.items).toHaveLength(1);
      expect(list.items[0]).toMatchObject({
        sales_order_id: x.id,
        source_type: 'SALES_ORDER',
        source_id: x.id,
        stock_transfer_id: null,
        document_no: x.document_no,
        expires_at: null,
      });
      await cancel(x.id, 2);
      checks.push('INVENTORY_READ_SALES_SOURCE_CURRENT_SCOPE');
    });
    it('12 config dinonaktifkan tetap mengizinkan pelepasan reservasi lama', async () => {
      const x = await draft();
      await confirm(x.id);
      const effective = await f.resolveReservationPolicy();
      const row = await f.db
        .transaction()
        .execute((trx) => f.policy.row(trx, f.actor, effective.id));
      await f.activateReservationPolicy(row, false);
      const pending = await draft();
      await reject(() => confirm(pending.id), 'DEPENDENCY_UNAVAILABLE');
      await cancel(x.id, 2);
      expect(await balance()).toMatchObject({ reserved_qty: '0.0000', available_qty: '10.0000' });
      checks.push('DEACTIVATED_CONFIG_RELEASE_OLD_RESERVATION_ALLOWED');
    });
    it('13 database menolak reserve/release tanpa command witness', async () => {
      const x = await draft();
      await reject(
        () =>
          sql`UPDATE sales_orders SET status='CONFIRMED',version_no=2 WHERE id=${x.id}`.execute(
            f.db,
          ),
        '23514',
      );
      await reject(
        () =>
          sql`UPDATE sales_orders SET status='CANCELLED',version_no=2 WHERE id=${x.id}`.execute(
            f.db,
          ),
        '23514',
      );
      checks.push('DIRECT_SQL_STATE_WITHOUT_WITNESS_BLOCKED');
    });
  },
);
