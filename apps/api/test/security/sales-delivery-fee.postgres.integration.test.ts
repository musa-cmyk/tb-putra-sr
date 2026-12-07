import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesSummaryService } from '../../src/modules/sales-report/sales-summary.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { DeliveryOrderService } from '../../src/modules/delivery/delivery-order.service.js';
import { DeliveryDispatchService } from '../../src/modules/delivery/delivery-dispatch.service.js';
import { DeliveryCompletionService } from '../../src/modules/delivery/delivery-completion.service.js';
import { DeliveryReturnService } from '../../src/modules/delivery/delivery-return.service.js';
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
import { DeliveryZoneService } from '../../src/modules/delivery/delivery-zone.service.js';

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
      completer: DeliveryCompletionService,
      returner: DeliveryReturnService,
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
          'delivery.prepare','delivery.dispatch','delivery.complete','delivery.attempt.create',
          'delivery.return','delivery.close')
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
      completer = new DeliveryCompletionService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
      );
      returner = new DeliveryReturnService(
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
    it('06 bukti terima: foto + nama + jam server; terima sebagian; HPP dicatat saat keluar dari perjalanan', async () => {
      const key = () => randomUUID();
      const jpeg = (tag: string) =>
        Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`synthetic-pod-${tag}`)]);
      const line = (
        await sql<{
          id: string;
        }>`SELECT id FROM delivery_order_items WHERE delivery_order_id=${sjId}::uuid`.execute(f.db)
      ).rows[0]!.id;
      const complete = (k: string, body: Record<string, unknown>) =>
        completer.complete(f.actor, k, sjId, {
          expected_version: 3,
          recipient_name: '  Bu   Ani  ',
          items: [{ delivery_order_item_id: line, delivered_qty: '2' }],
          ...body,
        });
      await expect(
        completer.uploadPhoto(f.actor, key(), sjId, Buffer.from('bukan foto')),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(completer.uploadPhoto(f.cashier, key(), sjId, jpeg('x'))).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      const photo = (await completer.uploadPhoto(f.actor, key(), sjId, jpeg('a'))) as {
        attachment_id: string;
        mime_type: string;
      };
      expect(photo.mime_type).toBe('image/jpeg');
      // A photo is required, quantities are bounded, and something must be delivered.
      await expect(complete(key(), { photo_attachment_id: randomUUID() })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(
        complete(key(), {
          photo_attachment_id: photo.attachment_id,
          items: [{ delivery_order_item_id: line, delivered_qty: '4' }],
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        complete(key(), {
          photo_attachment_id: photo.attachment_id,
          items: [{ delivery_order_item_id: line, delivered_qty: '0' }],
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        complete(key(), { photo_attachment_id: photo.attachment_id, expected_version: 2 }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const before = Date.now();
      const doneKey = key();
      const done = (await complete(doneKey, { photo_attachment_id: photo.attachment_id })) as {
        status: string;
        recipient_name: string;
        received_at: string;
        cost_of_goods_sold: string | null;
        inventory_posting_id: string;
      };
      expect(done).toMatchObject({ status: 'PARTIAL_DELIVERED', recipient_name: 'Bu Ani' });
      expect(Date.parse(done.received_at)).toBeGreaterThanOrEqual(before - 1000);
      // This fixture's opening stock has no recorded cost, so the cost stays unknown (COST-01: never
      // guessed); with a known cost the transfer pair carries it (inventory-costing suite).
      expect(done.cost_of_goods_sold).toBeNull();
      expect(await complete(doneKey, { photo_attachment_id: photo.attachment_id })).toEqual(done);
      const issue = (
        await sql<{ type: string; movement: string; qty: string; cost: string | null }>`SELECT
            l.location_type AS type,g.movement_type AS movement,g.qty_delta_base::text AS qty,
            g.unit_cost::text AS cost
          FROM inventory_ledger g JOIN stock_locations l ON l.company_id=g.company_id AND l.id=g.stock_location_id
          WHERE g.inventory_posting_id=${done.inventory_posting_id}::uuid`.execute(f.db)
      ).rows;
      expect(issue).toHaveLength(1);
      expect(issue[0]).toMatchObject({
        type: 'IN_TRANSIT',
        movement: 'SALE_ISSUE',
        qty: '-2.0000',
      });
      const departed = (
        await sql<{ cost: string | null }>`SELECT g.unit_cost::text AS cost FROM inventory_ledger g
          JOIN delivery_order_dispatches w ON w.inventory_posting_id=g.inventory_posting_id
          WHERE w.delivery_order_id=${sjId}::uuid AND g.movement_type='TRANSFER_IN'`.execute(f.db)
      ).rows;
      expect(issue[0]!.cost).toBe(departed[0]!.cost);
      const transitLeft = (
        await sql<{ qty: string }>`SELECT b.qty_balance::text qty FROM stock_balances b
          JOIN stock_locations l ON l.company_id=b.company_id AND l.id=b.stock_location_id
          WHERE b.company_id=${f.company} AND l.location_type='IN_TRANSIT'`.execute(f.db)
      ).rows;
      expect(transitLeft).toEqual([{ qty: '1.0000' }]); // the undelivered 1 is still on the road
      const pod = (
        await sql<{
          recipient_name: string;
          photo: string;
        }>`SELECT p.recipient_name,p.photo_attachment_id::text photo
          FROM proof_of_delivery p JOIN delivery_attempts t ON t.id=p.delivery_attempt_id
          WHERE t.delivery_order_id=${sjId}::uuid`.execute(f.db)
      ).rows;
      expect(pod).toEqual([{ recipient_name: 'Bu Ani', photo: photo.attachment_id }]);
      const served = await completer.photo(f.actor, sjId);
      expect(served.mime).toBe('image/jpeg');
      expect(served.bytes.equals(jpeg('a'))).toBe(true);
      // Completed once; history cannot be rewritten.
      await expect(
        complete(key(), { photo_attachment_id: photo.attachment_id, expected_version: 4 }),
      ).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      await expect(
        sql`UPDATE proof_of_delivery SET recipient_name='Orang lain'`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE delivery_order_items SET delivered_qty_base=3 WHERE delivery_order_id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE delivery_orders SET status='DELIVERED',version_no=version_no+1 WHERE id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }, 60000);
    // Warehouse balance of the sold SKU (on hand and reserved), and what is still on the road.
    const stockNow = async () => {
      const rows = (
        await sql<{
          type: string;
          on_hand: string;
          reserved: string;
        }>`SELECT l.location_type AS type,
            sum(b.qty_balance)::text AS on_hand,sum(b.reserved_qty)::text AS reserved
          FROM stock_balances b JOIN stock_locations l ON l.company_id=b.company_id AND l.id=b.stock_location_id
          WHERE b.company_id=${f.company} AND b.sku_id=${f.draftSku.id}::uuid
          GROUP BY l.location_type ORDER BY 1`.execute(f.db)
      ).rows;
      return Object.fromEntries(
        rows.map((r) => [r.type, { on_hand: r.on_hand, reserved: r.reserved }]),
      );
    };
    it('07 sisa terkirim sebagian kembali ke gudang sebagai stok bebas, lalu surat jalan ditutup', async () => {
      const key = () => randomUUID();
      const before = await stockNow();
      // Not yet returned: cannot close; wrong role, stale version refused.
      await expect(
        returner.close(f.actor, key(), sjId, { expected_version: 4 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        returner.returnToWarehouse(f.cashier, key(), sjId, { expected_version: 4 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        returner.returnToWarehouse(f.actor, key(), sjId, { expected_version: 3 }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      // A partly delivered trip cannot be recorded as failed.
      await expect(
        returner.fail(f.actor, key(), sjId, {
          expected_version: 4,
          outcome: 'FAILED',
          reason_code_id: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const backKey = key();
      const back = (await returner.returnToWarehouse(f.actor, backKey, sjId, {
        expected_version: 4,
      })) as { status: string; version_no: number; inventory_posting_id: string; lines: unknown };
      expect(back).toMatchObject({
        status: 'RETURNED',
        version_no: 5,
        lines: [{ line_no: 1, returned_qty_base: '1.0000' }],
      });
      expect(
        await returner.returnToWarehouse(f.actor, backKey, sjId, { expected_version: 4 }),
      ).toEqual(back);
      const moves = (
        await sql<{ type: string; movement: string; qty: string; posting: string }>`SELECT
            l.location_type AS type,g.movement_type AS movement,g.qty_delta_base::text AS qty,
            p.posting_type AS posting
          FROM inventory_ledger g JOIN stock_locations l ON l.company_id=g.company_id AND l.id=g.stock_location_id
          JOIN inventory_postings p ON p.company_id=g.company_id AND p.id=g.inventory_posting_id
          WHERE g.inventory_posting_id=${back.inventory_posting_id}::uuid ORDER BY g.qty_delta_base`.execute(
          f.db,
        )
      ).rows;
      expect(moves).toEqual([
        {
          type: 'IN_TRANSIT',
          movement: 'TRANSFER_OUT',
          qty: '-1.0000',
          posting: 'DELIVERY_RETURN',
        },
        { type: 'WAREHOUSE', movement: 'TRANSFER_IN', qty: '1.0000', posting: 'DELIVERY_RETURN' },
      ]);
      // Owner decision 2026-11-30: it is free stock again (on hand +1, nothing reserved for it).
      const after = await stockNow();
      expect(after.IN_TRANSIT).toEqual({ on_hand: '0.0000', reserved: '0.0000' });
      expect(Number(after.WAREHOUSE!.on_hand) - Number(before.WAREHOUSE!.on_hand)).toBe(1);
      expect(after.WAREHOUSE!.reserved).toBe(before.WAREHOUSE!.reserved);
      const lines = (
        await sql<{ returned: string }>`SELECT returned_qty_base::text AS returned
          FROM delivery_order_items WHERE delivery_order_id=${sjId}::uuid`.execute(f.db)
      ).rows;
      expect(lines).toEqual([{ returned: '1.0000' }]);
      await expect(
        returner.returnToWarehouse(f.actor, key(), sjId, { expected_version: 5 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        sql`UPDATE delivery_order_items SET returned_qty_base=0 WHERE delivery_order_id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        returner.close(f.cashier, key(), sjId, { expected_version: 5 }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const closed = (await returner.close(f.actor, key(), sjId, { expected_version: 5 })) as {
        status: string;
        version_no: number;
      };
      expect(closed).toMatchObject({ status: 'CLOSED', version_no: 6 });
      await expect(
        returner.close(f.actor, key(), sjId, { expected_version: 6 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        sql`UPDATE delivery_orders SET status='RETURNED',version_no=version_no+1 WHERE id=${sjId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      // (The surat jalan read needs delivery.order.read, which shared-database tests must not
      // grant; the document fields are covered by the web and browser tests.)
      const witness = (
        await sql<{ returns: number; closures: number }>`SELECT
            (SELECT count(*)::int FROM delivery_order_returns WHERE delivery_order_id=${sjId}::uuid) AS returns,
            (SELECT count(*)::int FROM delivery_order_closures WHERE delivery_order_id=${sjId}::uuid) AS closures`.execute(
          f.db,
        )
      ).rows[0];
      expect(witness).toEqual({ returns: 1, closures: 1 });
    }, 60000);
    it('08 kirim gagal dengan alasan: barang tetap di perjalanan sampai diterima kembali, lalu ditutup', async () => {
      const key = () => randomUUID();
      const sale = (
        await sql<{
          id: string;
          line: string;
        }>`SELECT d.sales_order_id AS id,i.sales_order_item_id AS line
          FROM delivery_orders d JOIN delivery_order_items i ON i.delivery_order_id=d.id
          WHERE d.id=${sjId}::uuid`.execute(f.db)
      ).rows[0]!;
      const sj = (await dlv.create(f.actor, key(), {
        sales_order_id: sale.id,
        delivery_address_id: address,
        scheduled_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(
          new Date(),
        ),
        recipient_name: 'Pak Mandor',
        recipient_phone: '0812 3456 7890',
        items: [{ sales_order_item_id: sale.line, qty: '2' }],
      })) as { id: string };
      const driver = (
        await sql<{ id: string }>`SELECT id FROM employees WHERE company_id=${f.company}
          AND employee_no='SPR-01'`.execute(f.db)
      ).rows[0]!.id;
      await dispatcher.ready(f.actor, key(), sj.id, { expected_version: 1 });
      await dispatcher.assign(f.actor, key(), sj.id, {
        expected_version: 2,
        driver_employee_id: driver,
      });
      await dispatcher.dispatch(f.actor, key(), sj.id, { expected_version: 2 });
      const away = await stockNow();
      expect(away.IN_TRANSIT!.on_hand).toBe('2.0000');
      const absent = randomUUID(),
        refused = randomUUID(),
        cancelReason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by)
        VALUES(${absent},${f.company},'delivery.fail','TIDAK_ADA','Penerima tidak ada di lokasi',false,${f.actor.userId}),
          (${refused},${f.company},'delivery.fail','DITOLAK','Barang ditolak pelanggan',true,${f.actor.userId}),
          (${cancelReason},${f.company},'delivery.cancel','JADWAL','Ganti jadwal',false,${f.actor.userId})`.execute(
        f.db,
      );
      const fail = (who: typeof f.actor, k: string, body: Record<string, unknown>) =>
        returner.fail(who, k, sj.id, { expected_version: 3, outcome: 'FAILED', ...body });
      // The document offers the failure reasons while the surat jalan is on the road.
      await expect(fail(f.cashier, key(), { reason_code_id: absent })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(fail(f.actor, key(), { reason_code_id: cancelReason })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(fail(f.actor, key(), { reason_code_id: refused })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(
        fail(f.actor, key(), { reason_code_id: absent, expected_version: 2 }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      // Not failed yet: nothing to return, and it cannot be closed.
      await expect(
        returner.returnToWarehouse(f.actor, key(), sj.id, { expected_version: 3 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const failKey = key();
      const failed = (await fail(f.actor, failKey, {
        reason_code_id: refused,
        note: '  Semen basah  ',
      })) as { status: string; version_no: number; reason: string; note: string };
      expect(failed).toMatchObject({
        status: 'FAILED',
        version_no: 4,
        reason: 'Barang ditolak pelanggan',
        note: 'Semen basah',
      });
      expect(
        await fail(f.actor, failKey, { reason_code_id: refused, note: '  Semen basah  ' }),
      ).toEqual(failed);
      const attempt = (
        await sql<{
          outcome: string;
          reason: string;
        }>`SELECT outcome,failure_reason_code_id::text AS reason
          FROM delivery_attempts WHERE delivery_order_id=${sj.id}::uuid`.execute(f.db)
      ).rows;
      expect(attempt).toEqual([{ outcome: 'FAILED', reason: refused }]);
      // Failing moves no stock: the goods are still on the road.
      expect((await stockNow()).IN_TRANSIT!.on_hand).toBe('2.0000');
      const photo = (await completer
        .uploadPhoto(
          f.actor,
          key(),
          sj.id,
          Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('x')]),
        )
        .catch((e: unknown) => e)) as { code?: string };
      expect(photo.code).toBe('STATE_CONFLICT');
      await expect(
        returner.close(f.actor, key(), sj.id, { expected_version: 4 }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        sql`UPDATE delivery_attempts SET failure_reason_code_id=${absent}::uuid WHERE delivery_order_id=${sj.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      const back = (await returner.returnToWarehouse(f.actor, key(), sj.id, {
        expected_version: 4,
      })) as { status: string; lines: unknown };
      expect(back).toMatchObject({
        status: 'RETURNED',
        lines: [{ line_no: 1, returned_qty_base: '2.0000' }],
      });
      const home = await stockNow();
      expect(home.IN_TRANSIT!.on_hand).toBe('0.0000');
      expect(Number(home.WAREHOUSE!.on_hand) - Number(away.WAREHOUSE!.on_hand)).toBe(2);
      const closed = (await returner.close(f.actor, key(), sj.id, { expected_version: 5 })) as {
        status: string;
      };
      expect(closed.status).toBe('CLOSED');
      const recorded = (
        await sql<{ reason: string; note: string }>`SELECT reason_code_id::text AS reason,note
          FROM delivery_order_failures WHERE delivery_order_id=${sj.id}::uuid`.execute(f.db)
      ).rows;
      expect(recorded).toEqual([{ reason: refused, note: 'Semen basah' }]);
      await expect(sql`DELETE FROM delivery_order_failures`.execute(f.db)).rejects.toMatchObject({
        code: '23514',
      });
      const events = (
        await sql<{ event_type: string }>`SELECT event_type FROM outbox_events
          WHERE aggregate_id=${sj.id}::uuid ORDER BY created_at`.execute(f.db)
      ).rows.map((e) => e.event_type);
      expect(events).toEqual(
        expect.arrayContaining(['delivery.failed', 'delivery.returned', 'delivery.closed']),
      );
    }, 60000);
    it('09 COST-01 laporan: HPP antar tercatat saat diterima; yang tidak sampai dipisah', async () => {
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('report.read','sales.order.read','report.margin.read') ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      let r: { profit: Record<string, unknown> };
      try {
        r = (await new SalesSummaryService(f.db, new AccessPolicyService(f.db)).summary(
          f.cashier,
          {},
        )) as { profit: Record<string, unknown> };
      } finally {
        // report.read stays catalog-only in shared-database tests (permission-catalog test).
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.cashierRole}
          AND permission_id IN (SELECT id FROM permissions
            WHERE code IN ('report.read','report.margin.read'))`.execute(f.db);
      }
      // The delivery line of 7 had 2 delivered (cost unknown: the fixture's opening stock has no
      // cost) and the rest returned to stock: not all with the customer, so it is shown apart and
      // never counted as profit at zero cost.
      expect(r.profit).toEqual({
        method: 'WEIGHTED_AVERAGE',
        goods_sales: '0.00',
        cogs: '0.00',
        returns_value: '0.00',
        returns_cost: '0.00',
        net_goods_sales: '0.00',
        net_cogs: '0.00',
        gross_profit: '0.00',
        margin_percent: null,
        not_delivered: { lines: 1, sales: '70.07' },
        unknown_cost: { lines: 0, sales: '0.00' },
        unknown_cost_returns: '0.00',
      });
    }, 30000);

    it('10 ZONE-01 zona ongkir: tarif zona terisi otomatis; menaikkan boleh, menurunkan perlu Pemeriksa', async () => {
      const zones = new DeliveryZoneService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
      );
      const grant = (role: string, codes: string[]) =>
        sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${role}::uuid,id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(f.db);
      await grant(f.role, ['master.delivery_zone.read', 'master.delivery_zone.manage']);
      await grant(f.cashierRole, ['master.delivery_zone.read']);
      // Only the manager sets zones; names are unique.
      await expect(
        zones.create(f.cashier, randomUUID(), { name: 'Zona 2', fee: '50000' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const zone = (await zones.create(f.actor, randomUUID(), {
        name: 'Zona 2',
        areas: 'Desa Sambi, Desa Demangan',
        fee: '50000',
      })) as { id: string; version_no: number; fee: string };
      expect(zone).toMatchObject({ fee: '50000.00', version_no: 1 });
      await expect(
        zones.create(f.actor, randomUUID(), { name: ' zona 2 ', fee: '1' }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await zones.list(f.cashier)).toEqual([
        expect.objectContaining({ id: zone.id, name: 'Zona 2' }),
      ]);
      // The zone fills the fee; raising it is free.
      const d = await create({ fulfillment_type: 'DELIVERY', delivery_zone_id: zone.id });
      expect(d.fee_total).toBe('50000.00');
      const raised = await patch(d, { delivery_fee: '75000' });
      expect(raised.fee_total).toBe('75000.00');
      // Lower than the zone fee needs sales.delivery_fee.below_zone.
      await expect(patch(raised, { delivery_fee: '20000' })).rejects.toMatchObject({
        code: 'FEE_BELOW_ZONE',
      });
      await grant(f.cashierRole, ['sales.delivery_fee.below_zone']);
      const lowered = await patch(raised, { delivery_fee: '20000' });
      expect(lowered.fee_total).toBe('20000.00');
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.cashierRole}::uuid
        AND permission_id IN (SELECT id FROM permissions WHERE code='sales.delivery_fee.below_zone')`.execute(
        f.db,
      );
      // Later edits that do not touch the fee keep the allowed lower fee.
      const kept = await patch(lowered, { settlement_intent: 'CASH' });
      expect(kept.fee_total).toBe('20000.00');
      // A changed zone fee does not move saved sales (snapshot); an inactive zone cannot be chosen.
      const updated = (await zones.update(f.actor, randomUUID(), zone.id, {
        name: 'Zona 2',
        areas: 'Desa Sambi',
        fee: '60000',
        active: false,
        expected_version: 1,
      })) as { version_no: number };
      expect(updated.version_no).toBe(2);
      await expect(
        zones.update(f.actor, randomUUID(), zone.id, {
          name: 'Zona 2',
          fee: '1',
          expected_version: 1,
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const stored = (
        await sql<{ zone: string; fee: string }>`SELECT delivery_zone_id::text zone,
          delivery_zone_fee::text fee FROM sales_orders WHERE id=${d.id}::uuid`.execute(f.db)
      ).rows[0];
      expect(stored).toEqual({ zone: zone.id, fee: '50000.00' });
      await expect(
        create({ fulfillment_type: 'DELIVERY', delivery_zone_id: zone.id }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        create({ fulfillment_type: 'PICKUP', delivery_zone_id: zone.id }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      // Switching to pickup clears the zone; zones are never deleted.
      const pickup = await patch(kept, { fulfillment_type: 'PICKUP' });
      expect(pickup.fee_total).toBe('0.00');
      expect(
        (
          await sql<{ zone: string | null }>`SELECT delivery_zone_id::text zone FROM sales_orders
            WHERE id=${d.id}::uuid`.execute(f.db)
        ).rows[0]!.zone,
      ).toBeNull();
      await expect(
        sql`DELETE FROM delivery_zones WHERE id=${zone.id}::uuid`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
    }, 60000);
  },
);
