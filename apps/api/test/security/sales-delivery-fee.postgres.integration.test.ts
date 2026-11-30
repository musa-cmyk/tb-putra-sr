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
        WHERE code IN (${SALES_RESERVATION_CONFIGURE},'delivery.order.create','delivery.order.read')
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
      })) as { document_no: string };
      expect(sj.document_no).toMatch(/^SJ\//u);
    }, 60000);
  },
);
