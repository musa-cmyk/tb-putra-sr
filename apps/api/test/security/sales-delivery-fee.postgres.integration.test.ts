import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { DeliveryOrderService } from '../../src/modules/delivery/delivery-order.service.js';
import { DeliveryDispatchService } from '../../src/modules/delivery/delivery-dispatch.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesReservationPolicyApprovalAdapter } from '../../src/modules/sales/sales-reservation-policy-approval.adapter.js';
import {
  SalesReservationPolicyService,
  SALES_RESERVATION_CONFIGURE,
  SALES_RESERVATION_POLICY_ACTIVATE,
  SALES_RESERVATION_POLICY_DEACTIVATE,
} from '../../src/modules/sales/sales-reservation-policy.service.js';
import { SalesStockReservationService } from '../../src/modules/sales/sales-stock-reservation.service.js';

// DLV-02 ongkir (Owner decision 2026-11-26): the fee is entered on the sale (DELIVERY only,
// default Rp0) and is part of the payable total, rounded to Rp100 together with the goods (SIP-02).
// Business (LIVE) runtime on a disposable database.
type Draft = {
  id: string;
  version_no: number;
  subtotal: string;
  fee_total: string;
  rounding_adjustment: string;
  grand_total: string;
};
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'DLV-02 ongkir pada draf penjualan usaha',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      customer: { id: string },
      policy: SalesReservationPolicyService,
      deliveryConfirm: SalesConfirmService,
      poster: SalesPostService,
      dlv: DeliveryOrderService,
      dispatcher: DeliveryDispatchService,
      sjId: string,
      sjVersion: number,
      address: string;
    const create = (changes: Record<string, unknown>) =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
          ...changes,
        }),
        f.context,
      ) as Promise<Draft>;
    const patch = (d: Draft, body: Record<string, unknown>) =>
      f.writer.update(
        f.cashier,
        randomUUID(),
        d.id,
        d.version_no,
        body,
        f.context,
      ) as Promise<Draft>;

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await salesConfirmFixture(pg.database, { live: true });
      customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Proyek antar' }),
      );
      // DLV-00 (Owner decision 2026-11-29): delivery stock is reserved at confirmation in the
      // business runtime too; the policy is made by the owner and approved by the checker.
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN (${SALES_RESERVATION_CONFIGURE},'delivery.order.create','delivery.assign',
          'delivery.prepare','delivery.dispatch')
        ON CONFLICT DO NOTHING`.execute(f.db);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('sales.order.post','inventory.reservation.read') ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      policy = new SalesReservationPolicyService(f.db, f.service, f.runtime);
      new SalesReservationPolicyApprovalAdapter(f.registry, policy).onModuleInit();
      for (const action of [
        SALES_RESERVATION_POLICY_ACTIVATE,
        SALES_RESERVATION_POLICY_DEACTIVATE,
      ]) {
        const id = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
          VALUES(${id},${f.company},'sales',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
          VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
      }
      deliveryConfirm = new SalesConfirmService(
        f.db,
        f.writer.pricing,
        f.runtime,
        f.audit,
        f.outbox,
        f.idempotency,
        undefined,
        new SalesStockReservationService(policy),
      );
      const inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
      poster = new SalesPostService(
        f.db,
        f.writer.access,
        f.runtime,
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
        new DocumentNumberService(f.audit),
      );
      dlv = new DeliveryOrderService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        new DocumentNumberService(f.audit),
      );
      dispatcher = new DeliveryDispatchService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
      );
      address = randomUUID();
      await sql`INSERT INTO customer_addresses(id,company_id,customer_id,address_type,label,address_line,
          city,is_default,created_by)
        VALUES(${address},${f.company},${customer.id}::uuid,'DELIVERY','Lokasi proyek','Jl. Raya Nogosari 12',
          'Boyolali',true,${f.actor.userId})`.execute(f.db);
    }, 90000);
    afterAll(async () => {
      await pg?.close();
    });

    it('01 antar dengan ongkir: total = barang + ongkir, dibulatkan ke Rp100 bersama', async () => {
      // Goods 70.07 (7 x 10.01) + fee 15,000 = 15,070.07 -> 15,100.00 (+29.93).
      const d = await create({ fulfillment_type: 'DELIVERY', delivery_fee: '15000' });
      expect(d).toMatchObject({
        subtotal: '70.07',
        fee_total: '15000.00',
        rounding_adjustment: '29.93',
        grand_total: '15100.00',
      });
      const stored = (
        await sql<{
          fee_total: string;
          grand_total: string;
        }>`SELECT fee_total::text,grand_total::text
          FROM sales_orders WHERE id=${d.id}::uuid`.execute(f.db)
      ).rows[0];
      expect(stored).toEqual({ fee_total: '15000.00', grand_total: '15100.00' });
    }, 30000);

    it('02 ubah draf: ongkir tetap bila tidak diisi, bisa diganti, dan hilang saat jadi ambil sendiri', async () => {
      const d = await create({ fulfillment_type: 'DELIVERY', delivery_fee: '10000' });
      const kept = await patch(d, { settlement_intent: 'CASH' });
      expect(kept.fee_total).toBe('10000.00');
      const changed = await patch(kept, { delivery_fee: '25000' });
      expect(changed).toMatchObject({ fee_total: '25000.00', grand_total: '25100.00' });
      const pickup = await patch(changed, { fulfillment_type: 'PICKUP' });
      expect(pickup).toMatchObject({ fee_total: '0.00', grand_total: '100.00' });
    }, 30000);

    it('03 ambil sendiri dengan ongkir ditolak; ongkir minus/aneh ditolak; database menolak jalan pintas', async () => {
      await expect(
        create({ fulfillment_type: 'PICKUP', delivery_fee: '5000' }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        create({ fulfillment_type: 'DELIVERY', delivery_fee: '-1' }),
      ).rejects.toBeTruthy();
      const p = await create({ fulfillment_type: 'PICKUP' });
      expect(p.fee_total).toBe('0.00');
      await expect(
        sql`UPDATE sales_orders SET fee_total=5000,grand_total=grand_total+5000 WHERE id=${p.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);
    it('04 mode usaha: antar + ongkir dikonfirmasi (stok ditahan), diposting jadi faktur, lalu surat jalan', async () => {
      const d = await create({
        fulfillment_type: 'DELIVERY',
        settlement_intent: 'CASH',
        delivery_fee: '15000',
      });
      const confirm = () =>
        deliveryConfirm.confirm(
          f.cashier,
          randomUUID(),
          d.id,
          { expected_version: d.version_no, reservation_policy: 'ON_CONFIRM' },
          f.context,
        ) as Promise<{ status: string; version_no: number }>;
      // No approved policy yet: confirmation stays closed.
      await expect(confirm()).rejects.toBeTruthy();
      const row = await policy.create(f.actor, randomUUID(), {
        scope_type: 'COMPANY',
        scope_id: f.company,
        timing: 'ON_CONFIRM',
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
        effective_from: new Date(Date.now() + 3000).toISOString(),
        effective_to: null,
        reason: 'Tahan stok pesanan antar saat konfirmasi (uji sintetis)',
      });
      const req = await policy.propose(
        f.actor,
        randomUUID(),
        row.id,
        row.version_no,
        true,
        'Aktifkan tahan stok antar (uji sintetis)',
        f.requests,
      );
      await f.actions.record(f.checker, req.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      await new Promise((r) => setTimeout(r, 3500));
      const c = await confirm();
      expect(c.status).toBe('CONFIRMED');
      const held = (
        await sql<{ qty: string; status: string }>`SELECT quantity_reserved_base::text qty,status
          FROM stock_reservations WHERE sales_order_id=${d.id}::uuid`.execute(f.db)
      ).rows;
      expect(held).toEqual([{ qty: '7.0000', status: 'ACTIVE' }]);
      const posted = (await poster.post(
        f.cashier,
        randomUUID(),
        d.id,
        { expected_version: c.version_no },
        f.context,
      )) as { status: string; invoice: { original_amount: string } };
      expect(posted).toMatchObject({ status: 'POSTED', invoice: { original_amount: '15100.00' } });
      const ar = (
        await sql<{ amount: string }>`SELECT amount_delta::text amount FROM receivable_ledger l
          JOIN sales_invoices i ON i.id=l.sales_invoice_id WHERE i.sales_order_id=${d.id}::uuid`.execute(
          f.db,
        )
      ).rows;
      expect(ar).toEqual([{ amount: '15100.00' }]);
      const line = (
        await sql<{
          id: string;
        }>`SELECT id FROM sales_order_items WHERE sales_order_id=${d.id}::uuid`.execute(f.db)
      ).rows[0]!.id;
      const sj = (await dlv.create(f.actor, randomUUID(), {
        sales_order_id: d.id,
        delivery_address_id: address,
        scheduled_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(
          new Date(),
        ),
        recipient_name: 'Pak Mandor',
        recipient_phone: '0812 3456 7890',
        items: [{ sales_order_item_id: line, qty: '3' }],
      })) as { id: string; document_no: string };
      expect(sj.document_no).toMatch(/^SJ\//u);
      sjId = sj.id;
      sjVersion = 1;
    }, 60000);
    it('05 tugaskan sopir, siap, berangkat: stok pindah ke perjalanan dan reservasi terpakai', async () => {
      const key = () => randomUUID();
      // Not READY yet and no driver: dispatch is refused.
      await expect(
        dispatcher.dispatch(f.actor, key(), sjId, { expected_version: sjVersion }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const driver = randomUUID();
      await sql`INSERT INTO employees(id,company_id,employee_no,branch_id,full_name,employment_status,created_by)
        VALUES(${driver},${f.company},'SPR-01',${f.branch},'Pak Sopir','ACTIVE',${f.actor.userId})`.execute(
        f.db,
      );
      const ready = (await dispatcher.ready(f.actor, key(), sjId, {
        expected_version: sjVersion,
      })) as { status: string; version_no: number };
      expect(ready).toMatchObject({ status: 'READY', version_no: 2 });
      await expect(
        dispatcher.dispatch(f.actor, key(), sjId, { expected_version: 2 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' }); // no driver yet
      await expect(
        dispatcher.assign(f.actor, key(), sjId, {
          expected_version: 2,
          driver_employee_id: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      const assigned = (await dispatcher.assign(f.actor, key(), sjId, {
        expected_version: 2,
        driver_employee_id: driver,
        vehicle_reference: ' AD 1234  XY ',
      })) as { driver_name: string; vehicle_reference: string };
      expect(assigned).toMatchObject({ driver_name: 'Pak Sopir', vehicle_reference: 'AD 1234 XY' });
      await expect(
        dispatcher.dispatch(f.cashier, key(), sjId, { expected_version: 2 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        dispatcher.dispatch(f.actor, key(), sjId, { expected_version: 1 }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const dispatchKey = key();
      const out = (await dispatcher.dispatch(f.actor, dispatchKey, sjId, {
        expected_version: 2,
      })) as {
        status: string;
        version_no: number;
        driver_name: string;
        inventory_posting_id: string;
      };
      expect(out).toMatchObject({
        status: 'OUT_FOR_DELIVERY',
        version_no: 3,
        driver_name: 'Pak Sopir',
      });
      // Replay with the same key returns the same answer and moves nothing twice.
      expect(
        await dispatcher.dispatch(f.actor, dispatchKey, sjId, { expected_version: 2 }),
      ).toEqual(out);
      const moves = (
        await sql<{
          type: string;
          qty: string;
        }>`SELECT l.location_type AS type,g.qty_delta_base::text AS qty
          FROM inventory_ledger g JOIN stock_locations l ON l.company_id=g.company_id AND l.id=g.stock_location_id
          WHERE g.inventory_posting_id=${out.inventory_posting_id}::uuid ORDER BY g.qty_delta_base`.execute(
          f.db,
        )
      ).rows;
      expect(moves).toEqual([
        { type: 'WAREHOUSE', qty: '-3.0000' },
        { type: 'IN_TRANSIT', qty: '3.0000' },
      ]);
      // The system "dalam perjalanan" location did not exist; the first dispatch created exactly one.
      expect(
        (
          await sql<{ code: string }>`SELECT code FROM stock_locations WHERE company_id=${f.company}
            AND location_type='IN_TRANSIT'`.execute(f.db)
        ).rows,
      ).toEqual([{ code: 'DALAM-PERJALANAN' }]);
      const reservation = (
        await sql<{
          consumed: string;
          status: string;
        }>`SELECT r.quantity_consumed_base::text consumed,r.status
          FROM stock_reservations r JOIN delivery_orders d ON d.sales_order_id=r.sales_order_id
          WHERE d.id=${sjId}::uuid`.execute(f.db)
      ).rows;
      expect(reservation).toEqual([{ consumed: '3.0000', status: 'PARTIAL' }]);
      const attempt = (
        await sql<{
          attempt_no: number;
          outcome: string;
        }>`SELECT attempt_no,outcome FROM delivery_attempts
          WHERE delivery_order_id=${sjId}::uuid`.execute(f.db)
      ).rows;
      expect(attempt).toEqual([{ attempt_no: 1, outcome: 'IN_PROGRESS' }]);
      // Once on the road: no second dispatch, no new driver, no shortcut back to the warehouse.
      await expect(
        dispatcher.dispatch(f.actor, key(), sjId, { expected_version: 3 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        dispatcher.assign(f.actor, key(), sjId, {
          expected_version: 3,
          driver_employee_id: driver,
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        sql`UPDATE delivery_orders SET status='READY',version_no=version_no+1 WHERE id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE delivery_order_items SET dispatched_qty_base=0 WHERE delivery_order_id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      const events = (
        await sql<{
          event_type: string;
        }>`SELECT event_type FROM outbox_events WHERE aggregate_id=${sjId}::uuid
          ORDER BY created_at`.execute(f.db)
      ).rows.map((e) => e.event_type);
      expect(events).toEqual(
        expect.arrayContaining(['delivery.ready', 'delivery.assigned', 'delivery.dispatched']),
      );
    }, 60000);
  },
);
