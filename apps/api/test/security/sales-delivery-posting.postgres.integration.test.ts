import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesCreditService } from '../../src/modules/sales/sales-credit.service.js';

// DLV-02a (SAL-07 "finalize financial document"; BR-09.03/09.04; Owner decision
// OPERATIONS_POLICY_OWNER_DECISION_2026-11-26): a confirmed DELIVERY sale is invoiced with its
// receivable, no stock leaves and every line keeps its full reservation; credit delivery works;
// a broken reservation blocks posting without any effect. Disposable LOCAL024 database.
type Receipt = {
  status: string;
  fulfillment_type: string;
  inventory_posting_id: string | null;
  cost_of_goods_sold: string | null;
  invoice: { id: string; document_no: string; invoice_date: string; due_date: string };
};

describe.skipIf(!process.env.LOCAL024_RUN)('DLV-02a posting penjualan antar', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    inventory: InventoryPostingService,
    confirmer: SalesConfirmService,
    poster: SalesPostService,
    buyer: string;

  const location = async (orderId: string) =>
    (
      await sql<{ sku_id: string; stock_location_id: string }>`SELECT sku_id,stock_location_id
        FROM sales_order_items WHERE sales_order_id=${orderId}::uuid ORDER BY line_no LIMIT 1`.execute(
        f.db,
      )
    ).rows[0]!;
  const receive = async (orderId: string) => {
    const l = await location(orderId);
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
    return l;
  };
  const delivery = async (changes: Record<string, unknown> = {}) => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ fulfillment_type: 'DELIVERY', customer_id: buyer, ...changes }),
      f.context,
    );
    const l = await receive(o.id);
    const c = (await confirmer.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1, reservation_policy: 'ON_CONFIRM' },
      f.context,
    )) as { version_no: number; reservation_ids: string[] };
    return { id: o.id, version: c.version_no, reservations: c.reservation_ids, ...l };
  };
  const post = (id: string, version: number) =>
    poster.post(f.cashier, randomUUID(), id, { expected_version: version }, f.context);
  const balance = async (sku: string, loc: string) =>
    (
      await sql<{ qty_balance: string; reserved_qty: string }>`SELECT qty_balance::text,
        reserved_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${sku}::uuid
        AND stock_location_id=${loc}::uuid`.execute(f.db)
    ).rows[0]!;
  const ledgerRows = async (invoiceId: string) =>
    (
      await sql`SELECT id FROM inventory_ledger WHERE company_id=${f.company}
        AND reference_id=${invoiceId}::uuid`.execute(f.db)
    ).rows.length;

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
    const credit = new SalesCreditService(
      f.db,
      f.writer.access,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.requests,
    );
    confirmer = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.adapter,
      f.reservations,
      undefined,
      credit,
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
      credit,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    buyer = (
      await f.customerService.saveCustomer(f.actor, randomUUID(), f.input({ name: 'Toko antar' }))
    ).id;
  }, 90000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 tunai antar: faktur + piutang terbit, stok tidak keluar, reservasi tetap utuh', async () => {
    const d = await delivery();
    const before = await balance(d.sku_id, d.stock_location_id);
    const r = (await post(d.id, d.version)) as Receipt;
    expect(r).toMatchObject({
      status: 'POSTED',
      fulfillment_type: 'DELIVERY',
      inventory_posting_id: null,
      cost_of_goods_sold: null,
      invoice: { status: 'POSTED' },
    });
    expect(r.invoice.due_date).toBe(r.invoice.invoice_date);
    expect(await balance(d.sku_id, d.stock_location_id)).toEqual(before);
    expect(await ledgerRows(r.invoice.id)).toBe(0);
    const held = (
      await sql<{ id: string; status: string; quantity_consumed_base: string }>`SELECT id,status,
        quantity_consumed_base::text FROM stock_reservations WHERE sales_order_id=${d.id}::uuid`.execute(
        f.db,
      )
    ).rows;
    expect(held.map((h) => h.id).sort()).toEqual([...d.reservations].sort());
    expect(held.every((h) => h.status === 'ACTIVE' && h.quantity_consumed_base === '0.0000')).toBe(
      true,
    );
    const witness = (
      await sql<{ inventory_posting_id: string | null }>`SELECT inventory_posting_id
        FROM sales_order_postings WHERE sales_order_id=${d.id}::uuid`.execute(f.db)
    ).rows;
    expect(witness).toEqual([{ inventory_posting_id: null }]);
    const receivable = (
      await sql`SELECT id FROM receivable_ledger WHERE sales_invoice_id=${r.invoice.id}::uuid
        AND entry_type='INVOICE'`.execute(f.db)
    ).rows;
    expect(receivable).toHaveLength(1);
  });

  it('02 kredit antar: jatuh tempo mengikuti tempo pelanggan', async () => {
    const c = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Kontraktor antar' }),
    );
    await sql`INSERT INTO customer_credit_profiles(id,company_id,customer_id,credit_limit,payment_term_days,
        credit_status,created_by,updated_by)
      VALUES(${randomUUID()},${f.company},${c.id}::uuid,'100000000'::numeric,14,'ACTIVE',
        ${f.actor.userId},${f.actor.userId})`.execute(f.db);
    const d = await delivery({ customer_id: c.id, settlement_intent: 'CREDIT' });
    const r = (await post(d.id, d.version)) as Receipt;
    expect(r).toMatchObject({ fulfillment_type: 'DELIVERY', inventory_posting_id: null });
    const days = (
      await sql<{
        d: number;
      }>`SELECT (${r.invoice.due_date}::date - ${r.invoice.invoice_date}::date)::int d`.execute(
        f.db,
      )
    ).rows[0]!.d;
    expect(days).toBe(14);
    expect(
      (
        await sql`SELECT id FROM sales_credit_postings WHERE sales_order_id=${d.id}::uuid`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
  });

  it('03 ambil sendiri tetap mengeluarkan stok (regresi)', async () => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: buyer }),
      f.context,
    );
    await receive(o.id);
    const c = (await confirmer.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1 },
      f.context,
    )) as { version_no: number };
    const r = (await post(o.id, c.version_no)) as Receipt;
    expect(r.fulfillment_type).toBe('PICKUP');
    expect(r.inventory_posting_id).toEqual(expect.any(String));
    expect(await ledgerRows(r.invoice.id)).toBeGreaterThan(0);
  });
  it('04 reservasi yang tidak utuh menolak posting tanpa efek', async () => {
    const d = await delivery();
    // Disposable database only: break the reservation the way a stray writer would.
    await f.db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE stock_reservations DISABLE TRIGGER USER`.execute(trx);
      await sql`UPDATE stock_reservations SET quantity_consumed_base='0.5000'
        WHERE sales_order_id=${d.id}::uuid`.execute(trx);
      await sql`ALTER TABLE stock_reservations ENABLE TRIGGER USER`.execute(trx);
    });
    const invoices = async () =>
      (await sql`SELECT id FROM sales_invoices WHERE sales_order_id=${d.id}::uuid`.execute(f.db))
        .rows.length;
    await expect(post(d.id, d.version)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await invoices()).toBe(0);
  });
});
