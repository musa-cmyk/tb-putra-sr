import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';

// SIP-A PR-B: CMD-03 / SAL-07 pickup posting on a disposable LOCAL024 database only.
describe.skipIf(!process.env.LOCAL024_RUN)('SIP-A posting penjualan ambil sendiri', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    customer: { id: string },
    inventory: InventoryPostingService,
    service: SalesPostService,
    tables: string[] = [];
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
  const reject = async (work: () => Promise<unknown>, match: Record<string, unknown>) => {
    const before = await snap();
    await expect(work()).rejects.toMatchObject(match);
    expect(await snap()).toEqual(before);
  };
  // Confirmation itself checks available stock, so stock is received before confirming.
  const confirmed = async (extra: Record<string, unknown> = {}, stock = '5.0000') => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customer.id, settlement_intent: 'CASH', ...extra }),
      f.context,
    );
    const l = await line(o.id);
    await receive(l.stock_location_id, l.sku_id, stock, '7.000000');
    const c = (await f.deliveryConfirm.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1 },
      f.context,
    )) as { version_no: number; status: string };
    expect(c.status).toBe('CONFIRMED');
    return { ...o, version_no: c.version_no };
  };
  const line = async (orderId: string) =>
    (
      await sql<{
        sku_id: string;
        stock_location_id: string;
        qty_base: string;
      }>`SELECT sku_id,stock_location_id,qty_base::text FROM sales_order_items
        WHERE company_id=${f.company} AND sales_order_id=${orderId}::uuid ORDER BY line_no LIMIT 1`.execute(
        f.db,
      )
    ).rows[0]!;
  const receive = (location: string, sku: string, quantity: string, cost: string) =>
    inventory.post(f.actor, `sip-b-${randomUUID()}`, {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: location,
      sku_id: sku,
      quantity,
      unit_cost: cost,
      occurred_at: new Date().toISOString(),
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
  const balance = async (location: string, sku: string) =>
    (
      await sql<{
        qty: string;
        avg: string | null;
      }>`SELECT qty_balance::text qty,average_cost::text avg FROM stock_balances
        WHERE company_id=${f.company} AND stock_location_id=${location} AND sku_id=${sku}`.execute(
        f.db,
      )
    ).rows[0];
  const drain = async (location: string, sku: string) => {
    const b = await balance(location, sku);
    if (b && Number(b.qty) > 0)
      await inventory.post(f.actor, `sip-b-${randomUUID()}`, {
        posting_type: 'SALE_ISSUE',
        movement_type: 'SALE_ISSUE',
        stock_location_id: location,
        sku_id: sku,
        quantity: b.qty,
        occurred_at: new Date().toISOString(),
        reference_type: 'SALE_ISSUE',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
      });
  };
  const post = (id: string, version: number, key = randomUUID()) =>
    service.post(f.cashier, key, id, { expected_version: version }, f.context) as Promise<{
      id: string;
      status: string;
      version_no: number;
      grand_total: string;
      inventory_posting_id: string;
      cost_of_goods_sold: string | null;
      invoice: { id: string; document_no: string; status: string; remaining_amount: string };
    }>;

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    customer = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Pelanggan Umum sintetis' }),
    );
    inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
    service = new SalesPostService(
      f.db,
      f.writer.access,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      inventory,
      new DocumentNumberService(f.audit),
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    tables = (
      await sql<{
        table_name: string;
      }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
        f.db,
      )
    ).rows.map((r) => r.table_name);
  }, 60000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 posting menerbitkan faktur, mengurangi stok dengan HPP rata-rata, dan mencatat piutang', async () => {
    // Fixture stock came from an opening balance without cost: HPP stays unknown, never guessed.
    const legacy = await confirmed();
    const legacyLine = await line(legacy.id);
    expect((await balance(legacyLine.stock_location_id, legacyLine.sku_id))?.avg).toBeNull();
    expect((await post(legacy.id, legacy.version_no)).cost_of_goods_sold).toBeNull();
    // Once the old stock is sold out, a costed receipt starts a known weighted average.
    await drain(legacyLine.stock_location_id, legacyLine.sku_id);
    const o = await confirmed({}, '10.0000');
    const l = await line(o.id);
    const start = Number((await balance(l.stock_location_id, l.sku_id))!.qty);
    const r = await post(o.id, o.version_no);
    expect(r).toMatchObject({
      id: o.id,
      status: 'POSTED',
      version_no: o.version_no + 1,
      grand_total: o.grand_total,
      invoice: {
        document_no: 'DEMO-INV-000002',
        status: 'POSTED',
        remaining_amount: o.grand_total,
      },
    });
    const qty = Number(l.qty_base);
    expect(r.cost_of_goods_sold).toBe((qty * 7).toFixed(2));
    expect(await balance(l.stock_location_id, l.sku_id)).toEqual({
      qty: (start - qty).toFixed(4),
      avg: '7.000000',
    });
    const invoice = (
      await sql<{
        status: string;
        original: string;
        paid: string;
        remaining: string;
        payment_status: string;
        customer_id: string;
        items: string;
      }>`SELECT i.status,i.original_amount::text original,i.paid_amount_cache::text paid,
          i.remaining_amount_cache::text remaining,i.payment_status,i.customer_id,
          (SELECT count(*)::text FROM sales_invoice_items x WHERE x.sales_invoice_id=i.id) items
        FROM sales_invoices i WHERE i.id=${r.invoice.id}`.execute(f.db)
    ).rows[0];
    expect(invoice).toEqual({
      status: 'POSTED',
      original: o.grand_total,
      paid: '0.00',
      remaining: o.grand_total,
      payment_status: 'UNPAID',
      customer_id: customer.id,
      items: String(o.items.length),
    });
    const ar = (
      await sql<{
        entry_type: string;
        amount: string;
      }>`SELECT entry_type,amount_delta::text amount FROM receivable_ledger WHERE sales_invoice_id=${r.invoice.id}`.execute(
        f.db,
      )
    ).rows;
    expect(ar).toEqual([{ entry_type: 'INVOICE', amount: o.grand_total }]);
    const stock = (
      await sql<{
        movement_type: string;
        reference_type: string;
        reference_id: string;
      }>`SELECT movement_type,reference_type,reference_id FROM inventory_ledger WHERE inventory_posting_id=${r.inventory_posting_id}`.execute(
        f.db,
      )
    ).rows;
    expect(stock).toEqual([
      { movement_type: 'SALE_ISSUE', reference_type: 'SALES_INVOICE', reference_id: r.invoice.id },
    ]);
    const order = (
      await sql<{
        status: string;
        posted_by: string;
      }>`SELECT status,posted_by FROM sales_orders WHERE id=${o.id}`.execute(f.db)
    ).rows[0];
    expect(order).toEqual({ status: 'POSTED', posted_by: f.cashier.userId });
    const witness =
      await sql`SELECT 1 FROM sales_order_postings WHERE sales_order_id=${o.id}`.execute(f.db);
    expect(witness.rows).toHaveLength(1);
    const events = (
      await sql<{
        event_type: string;
      }>`SELECT event_type FROM outbox_events WHERE aggregate_id IN (${o.id}::uuid,${r.invoice.id}::uuid)
        AND event_type LIKE '%.posted' ORDER BY event_type`.execute(f.db)
    ).rows.map((e) => e.event_type);
    expect(events).toEqual(['sales.invoice.posted', 'sales.order.posted']);
  }, 30000);

  it('02 kirim ulang dengan kunci sama tidak menggandakan faktur, stok, atau piutang', async () => {
    const o = await confirmed();
    const key = randomUUID();
    const first = await post(o.id, o.version_no, key);
    const before = await snap();
    expect(await post(o.id, o.version_no, key)).toEqual(first);
    expect(await snap()).toEqual(before);
    // A new key on an already posted order is refused without any effect.
    await reject(() => post(o.id, o.version_no + 1), { code: 'STATE_CONFLICT' });
    await reject(() => post(o.id, o.version_no), { code: 'VERSION_CONFLICT' });
  }, 30000);

  it('03 dua kasir menekan posting bersamaan: hanya satu faktur yang terbit', async () => {
    const o = await confirmed();
    const results = await Promise.allSettled([post(o.id, o.version_no), post(o.id, o.version_no)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const invoices = await sql`SELECT 1 FROM sales_invoices WHERE sales_order_id=${o.id}`.execute(
      f.db,
    );
    expect(invoices.rows).toHaveLength(1);
  }, 30000);

  it('04 stok tidak cukup: seluruh posting dibatalkan tanpa faktur atau piutang', async () => {
    const o = await confirmed();
    const l = await line(o.id);
    await drain(l.stock_location_id, l.sku_id);
    await reject(() => post(o.id, o.version_no), { code: 'INSUFFICIENT_STOCK' });
  }, 30000);

  it('05 pembeli tanpa pelanggan diminta memilih pelanggan Umum', async () => {
    const o = await confirmed({ customer_id: undefined });
    await reject(() => post(o.id, o.version_no), {
      code: 'VALIDATION_FAILED',
      fieldErrors: [expect.objectContaining({ code: 'CUSTOMER_REQUIRED' })],
    });
  }, 30000);

  it('06 tanpa izin posting ditolak; draft belum dikonfirmasi ditolak', async () => {
    const o = await confirmed();
    await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.cashierRole}
      AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.post')`.execute(f.db);
    try {
      await reject(() => post(o.id, o.version_no), { code: 'FORBIDDEN' });
    } finally {
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
    }
    const d = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customer.id, settlement_intent: 'CASH' }),
      f.context,
    );
    await reject(() => post(d.id, 1), { code: 'STATE_CONFLICT' });
  }, 30000);

  it('07 database menolak status POSTED tanpa bukti posting dan faktur POSTED tanpa piutang', async () => {
    const o = await confirmed();
    await expect(
      sql`UPDATE sales_orders SET status='POSTED',version_no=version_no+1,posted_at=now(),posted_by=updated_by WHERE id=${o.id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.db.transaction().execute(async (trx) => {
        const id = randomUUID();
        await sql`INSERT INTO sales_invoices(id,company_id,branch_id,document_no,status,created_by,updated_by,
            sales_order_id,customer_id,invoice_date,due_date,original_amount,paid_amount_cache,
            remaining_amount_cache,payment_status,posted_at,posted_by)
          VALUES(${id},${f.company},${f.context.branch_id},${'FAKE-' + id.slice(0, 8)},'POSTED',
            ${f.cashier.userId},${f.cashier.userId},${o.id}::uuid,${customer.id}::uuid,current_date,
            current_date,${o.grand_total}::numeric,0,${o.grand_total}::numeric,'UNPAID',now(),
            ${f.cashier.userId})`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '23514' });
  }, 30000);

  it('08 pesanan harga di bawah minimum yang disetujui checker (APPROVED) dapat diposting', async () => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customer.id, settlement_intent: 'CASH' }),
      f.context,
    );
    const l = await line(o.id);
    await receive(l.stock_location_id, l.sku_id, '5.0000', '7.000000');
    const proposal = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      {
        order_id: o.id,
        expected_order_version: 1,
        lines: o.items.map((item) => ({
          line_id: item.id,
          price_override: '7.00',
          line_discount_amount: '0.00',
          reason_code_id: f.manualReason,
          note: 'Harga khusus sintetis',
          attachment_ids: [],
        })),
        invoice_discount_amount: '0.00',
      },
      f.context,
    );
    const pending = (await f.approvalConfirm.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1, manual_proposal_id: proposal.id },
      f.context,
    )) as unknown as { status: string; approval_request_id: string };
    expect(pending.status).toBe('PENDING_APPROVAL');
    // Posting is refused while the checker has not decided.
    await reject(() => post(o.id, 2), { code: 'STATE_CONFLICT' });
    await f.actions.record(f.checker, pending.approval_request_id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const r = await post(o.id, 3);
    expect(r).toMatchObject({ status: 'POSTED', version_no: 4, invoice: { status: 'POSTED' } });
    const invoice = (
      await sql<{
        original: string;
      }>`SELECT original_amount::text original FROM sales_invoices WHERE id=${r.invoice.id}`.execute(
        f.db,
      )
    ).rows[0];
    expect(invoice?.original).toBe(r.grand_total);
  }, 30000);
});
