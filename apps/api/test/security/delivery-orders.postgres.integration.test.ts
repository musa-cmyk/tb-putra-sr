import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { DeliveryOrderService } from '../../src/modules/delivery/delivery-order.service.js';

// DLV-02b (Lock API DLV-02 create; DLV-04 cancel; BR-09.01/09.02/09.05/09.11; Owner decision
// DLV-03 partial allowed): surat jalan cut from a posted delivery sale, partial and split, never
// more than sold; cancel only WAITING; recipient/address snapshot; DB guards; scope and permission.
// No stock effect: reservations stay intact. Disposable LOCAL024 database.
type Plan = {
  lines: { sales_order_item_id: string; remaining_qty_base: string; planned_qty_base: string }[];
  addresses: { id: string }[];
  fully_planned: boolean;
};
type Created = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  items: { planned_qty_base: string; remaining_after: string }[];
};

describe.skipIf(!process.env.LOCAL024_RUN)('DLV-02b surat jalan', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    inventory: InventoryPostingService,
    confirmer: SalesConfirmService,
    poster: SalesPostService,
    dlv: DeliveryOrderService,
    buyer: string,
    address: string,
    reason: string;

  const postedDelivery = async (qty = '3.0000') => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({
        fulfillment_type: 'DELIVERY',
        customer_id: buyer,
        items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty }],
      }),
      f.context,
    );
    const l = (
      await sql<{ sku_id: string; stock_location_id: string }>`SELECT sku_id,stock_location_id
        FROM sales_order_items WHERE sales_order_id=${o.id}::uuid LIMIT 1`.execute(f.db)
    ).rows[0]!;
    await inventory.post(f.actor, `dlv-${randomUUID()}`, {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: l.stock_location_id,
      sku_id: l.sku_id,
      quantity: '5.0000',
      unit_cost: '7.000000',
      occurred_at: new Date().toISOString(),
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
    const c = (await confirmer.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1, reservation_policy: 'ON_CONFIRM' },
      f.context,
    )) as { version_no: number };
    await poster.post(f.cashier, randomUUID(), o.id, { expected_version: c.version_no }, f.context);
    return o.id;
  };
  const today = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  const input = (orderId: string, line: string, qty: string) => ({
    sales_order_id: orderId,
    delivery_address_id: address,
    scheduled_date: today(),
    recipient_name: 'Pak Mandor',
    recipient_phone: '0812 3456 7890',
    items: [{ sales_order_item_id: line, qty }],
  });
  const count = async (orderId: string) =>
    (await sql`SELECT id FROM delivery_orders WHERE sales_order_id=${orderId}::uuid`.execute(f.db))
      .rows.length;

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
    confirmer = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.adapter,
      f.reservations,
    );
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
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
    // A dedicated logistics role for the full-company actor only (its other role is shared).
    const logistics = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES(${logistics},${f.company},'DLV_ADMIN','Admin pengiriman',false,${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.company},${f.actor.userId},${logistics},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${logistics},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('delivery.order.create','delivery.order.update','delivery.order.read',
        'delivery.order.print')`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    buyer = (
      await f.customerService.saveCustomer(f.actor, randomUUID(), f.input({ name: 'Proyek Ruko' }))
    ).id;
    address = randomUUID();
    await sql`INSERT INTO customer_addresses(id,company_id,customer_id,address_type,label,address_line,
        city,is_default,created_by)
      VALUES(${address},${f.company},${buyer}::uuid,'DELIVERY','Lokasi proyek','Jl. Raya Nogosari 12',
        'Boyolali',true,${f.actor.userId})`.execute(f.db);
    reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by)
      VALUES(${reason},${f.company},'delivery.cancel','JADWAL_PELANGGAN','Pelanggan minta ganti jadwal',
        false,${f.actor.userId})`.execute(f.db);
  }, 120000);
  afterAll(async () => {
    await pg?.close();
  });

  let order: string, line: string, first: Created;
  it('01 kirim sebagian: surat jalan pertama 1 dari 3, sisa 2; stok tidak bergerak', async () => {
    order = await postedDelivery();
    const plan = (await dlv.plan(f.actor, order)) as Plan;
    line = plan.lines[0]!.sales_order_item_id;
    expect(plan.lines[0]!.remaining_qty_base).toBe('3.0000');
    expect(plan.addresses.map((a) => a.id)).toEqual([address]);
    const reserved = async () =>
      (
        await sql<{ s: string }>`SELECT sum(quantity_reserved_base-quantity_consumed_base)::text s
          FROM stock_reservations WHERE sales_order_id=${order}::uuid AND status='ACTIVE'`.execute(
          f.db,
        )
      ).rows[0]!.s;
    const before = await reserved();
    first = (await dlv.create(f.actor, randomUUID(), input(order, line, '1'))) as Created;
    expect(first).toMatchObject({ status: 'WAITING', version_no: 1 });
    expect(first.document_no).toMatch(/^SJ\/[A-Z0-9_-]+\/\d{6}\/0001$/u);
    expect(first.items[0]).toMatchObject({ planned_qty_base: '1.0000', remaining_after: '2.0000' });
    expect(await reserved()).toBe(before);
    const again = (await dlv.plan(f.actor, order)) as Plan;
    expect(again.lines[0]).toMatchObject({
      planned_qty_base: '1.0000',
      remaining_qty_base: '2.0000',
    });
    const doc = (await dlv.document(f.actor, first.id)) as {
      recipient_name: string;
      address_text: string;
      items: { name: string; planned_qty_base: string }[];
      cancel_reasons: { id: string; name: string; requires_note: boolean }[];
    };
    expect(doc).toMatchObject({
      recipient_name: 'Pak Mandor',
      address_text: 'Jl. Raya Nogosari 12, Boyolali',
    });
    expect(doc.items[0]!.planned_qty_base).toBe('1.0000');
    // Cancel reasons come with the document (WAITING + update permission).
    expect(doc.cancel_reasons.map((r) => r.name)).toContain('Pelanggan minta ganti jadwal');
  });

  it('02 sisa dikirim dengan surat jalan kedua; lebih dari sisa ditolak tanpa efek', async () => {
    const key = randomUUID();
    const second = (await dlv.create(f.actor, key, input(order, line, '2'))) as Created;
    expect(second.document_no).toMatch(/\/0002$/u);
    // Same key replays the same result, nothing new is written.
    expect(await dlv.create(f.actor, key, input(order, line, '2'))).toEqual(second);
    expect(((await dlv.plan(f.actor, order)) as Plan).fully_planned).toBe(true);
    const n = await count(order);
    await expect(
      dlv.create(f.actor, randomUUID(), input(order, line, '0.5')),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await count(order)).toBe(n);
  });

  it('03 batal sebelum berangkat mengembalikan sisa; batal kedua dan versi lama ditolak', async () => {
    await expect(
      dlv.cancel(f.actor, randomUUID(), first.id, { expected_version: 9, reason_code_id: reason }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const c = await dlv.cancel(f.actor, randomUUID(), first.id, {
      expected_version: 1,
      reason_code_id: reason,
    });
    expect(c).toMatchObject({ status: 'CANCELLED', version_no: 2 });
    expect(((await dlv.plan(f.actor, order)) as Plan).lines[0]!.remaining_qty_base).toBe('1.0000');
    await expect(
      dlv.cancel(f.actor, randomUUID(), first.id, { expected_version: 2, reason_code_id: reason }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('04 hanya dari penjualan antar yang sudah diposting', async () => {
    const pickup = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: buyer }),
      f.context,
    );
    await expect(dlv.plan(f.actor, pickup.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const draft = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ fulfillment_type: 'DELIVERY', customer_id: buyer }),
      f.context,
    );
    const lineId = (
      await sql<{
        id: string;
      }>`SELECT id FROM sales_order_items WHERE sales_order_id=${draft.id}::uuid`.execute(f.db)
    ).rows[0]!.id;
    await expect(
      dlv.create(f.actor, randomUUID(), input(draft.id, lineId, '1')),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await count(draft.id)).toBe(0);
  });

  it('05 tanpa izin ditolak; database menolak jalan pintas', async () => {
    await expect(dlv.plan(f.cashier, order)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      dlv.create(f.cashier, randomUUID(), input(order, line, '1')),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // A delivery order without its creation witness fails at commit.
    await expect(
      f.db.transaction().execute(async (trx) => {
        const wh = (
          await sql<{ warehouse_id: string }>`SELECT sl.warehouse_id FROM sales_order_items l
            JOIN stock_locations sl ON sl.id=l.stock_location_id WHERE l.id=${line}::uuid`.execute(
            trx,
          )
        ).rows[0]!.warehouse_id;
        await sql`INSERT INTO delivery_orders(id,company_id,branch_id,document_no,status,created_by,updated_by,
            sales_order_id,customer_id,delivery_address_id,source_warehouse_id)
          VALUES(${randomUUID()},${f.company},${f.branch},'SJ-PALSU','WAITING',${f.actor.userId},${f.actor.userId},
            ${order}::uuid,${buyer}::uuid,${address}::uuid,${wh}::uuid)`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '23514' });
    // A status jump outside the explicit commands is refused.
    const open = (
      await sql<{ id: string }>`SELECT id FROM delivery_orders WHERE sales_order_id=${order}::uuid
        AND status='WAITING'`.execute(f.db)
    ).rows[0]!.id;
    await expect(
      sql`UPDATE delivery_orders SET status='OUT_FOR_DELIVERY' WHERE id=${open}::uuid`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM delivery_orders WHERE id=${open}::uuid`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('06 cetak surat jalan A5: salinan 1, cetak ulang tercatat; batal tidak bisa dicetak', async () => {
    type Printed = {
      print_id: string;
      copy_no: number;
      reprint: boolean;
      layout: string;
      delivery: {
        document_no: string;
        recipient_name: string;
        address_text: string;
        invoice_no: string;
      };
      items: { name: string; qty: string; unit: string }[];
    };
    const open = (
      await sql<{ id: string; document_no: string }>`SELECT id,document_no FROM delivery_orders
        WHERE sales_order_id=${order}::uuid AND status='WAITING'`.execute(f.db)
    ).rows[0]!;
    const key = randomUUID();
    const one = (await dlv.print(f.actor, key, open.id, {})) as Printed;
    expect(one).toMatchObject({ copy_no: 1, reprint: false, layout: 'A5' });
    expect(one.delivery).toMatchObject({
      document_no: open.document_no,
      recipient_name: 'Pak Mandor',
      address_text: 'Jl. Raya Nogosari 12, Boyolali',
    });
    expect(one.delivery.invoice_no).toBeTruthy();
    expect(one.items[0]).toMatchObject({ qty: '2' });
    // Retrying the same request does not add a copy.
    expect(await dlv.print(f.actor, key, open.id, {})).toEqual(one);
    const two = (await dlv.print(f.actor, randomUUID(), open.id, {
      reason: '  kertas  sobek ',
    })) as Printed;
    expect(two).toMatchObject({ copy_no: 2, reprint: true });
    const rows = (
      await sql<{ copy_no: number; reason: string | null }>`SELECT copy_no,reason
        FROM delivery_order_prints WHERE delivery_order_id=${open.id}::uuid ORDER BY copy_no`.execute(
        f.db,
      )
    ).rows;
    expect(rows).toEqual([
      { copy_no: 1, reason: null },
      { copy_no: 2, reason: 'kertas sobek' },
    ]);
    const audits = (
      await sql<{ action: string }>`SELECT action FROM audit_logs WHERE entity_id=${open.id}::uuid
        AND action LIKE 'delivery.order.%printed' ORDER BY occurred_at`.execute(f.db)
    ).rows.map((r) => r.action);
    expect(audits).toEqual(['delivery.order.printed', 'delivery.order.reprinted']);
    // The delivery order itself is untouched by printing.
    expect(
      (
        await sql<{
          v: number;
        }>`SELECT version_no v FROM delivery_orders WHERE id=${open.id}::uuid`.execute(f.db)
      ).rows[0]!.v,
    ).toBe(1);
    await expect(dlv.print(f.actor, randomUUID(), first.id, {})).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await expect(dlv.print(f.cashier, randomUUID(), open.id, {})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      dlv.print(f.actor, randomUUID(), open.id, { layout: 'THERMAL_80' }),
    ).rejects.toBeTruthy();
    // History is append-only and must match its delivery order.
    await expect(
      sql`UPDATE delivery_order_prints SET reason='ubah' WHERE delivery_order_id=${open.id}::uuid`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM delivery_order_prints WHERE delivery_order_id=${open.id}::uuid`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`INSERT INTO delivery_order_prints(id,company_id,branch_id,delivery_order_id,document_no,copy_no,layout,printed_by)
        VALUES(${randomUUID()},${f.company},${f.branch},${open.id}::uuid,'SJ-PALSU',9,'A5',${f.actor.userId})`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`INSERT INTO delivery_order_prints(id,company_id,branch_id,delivery_order_id,document_no,copy_no,layout,printed_by)
        SELECT ${randomUUID()},company_id,branch_id,id,document_no,1,'A5',${f.actor.userId}
        FROM delivery_orders WHERE id=${first.id}::uuid`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
