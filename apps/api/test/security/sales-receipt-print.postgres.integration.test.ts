import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesReceiptPrintService } from '../../src/modules/sales/sales-receipt-print.service.js';

// PRINT-01 (Owner decisions 2026-11-19: NEXT-01, NEXT-03 thermal 80 mm): print and reprint a
// posted sale; every print is recorded; printing changes no sale, stock or money.
// Same disposable LOCAL024 database as the pickup posting test (SIP-A).
describe.skipIf(!process.env.LOCAL024_RUN)('PRINT-01 cetak struk penjualan', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    customer: { id: string },
    inventory: InventoryPostingService,
    poster: SalesPostService,
    printer: SalesReceiptPrintService,
    posted: { id: string; grand_total: string; invoice: { id: string; document_no: string } };

  const confirmed = async () => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customer.id, settlement_intent: 'CASH' }),
      f.context,
    );
    const l = (
      await sql<{ sku_id: string; stock_location_id: string }>`SELECT sku_id,stock_location_id
        FROM sales_order_items WHERE company_id=${f.company} AND sales_order_id=${o.id}::uuid
        ORDER BY line_no LIMIT 1`.execute(f.db)
    ).rows[0]!;
    await inventory.post(f.actor, `print-${randomUUID()}`, {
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
    const c = (await f.deliveryConfirm.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1 },
      f.context,
    )) as { version_no: number };
    return { ...o, version_no: c.version_no };
  };
  const print = (orderId: string, body: unknown = {}, key = randomUUID(), actor = f.cashier) =>
    printer.print(actor, orderId, key, body);
  const money = async () =>
    (
      await sql`SELECT (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM sales_invoices i
          WHERE i.company_id=${f.company}) inv,
        (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.stock_location_id,b.sku_id) FROM stock_balances b
          WHERE b.company_id=${f.company}) stock,
        (SELECT count(*) FROM receivable_ledger WHERE company_id=${f.company}) ar`.execute(f.db)
    ).rows[0];

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    customer = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Pelanggan Umum cetak' }),
    );
    inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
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
    printer = new SalesReceiptPrintService(
      f.db,
      f.writer.access,
      f.reader,
      f.audit,
      f.outbox,
      f.idempotency,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('sales.order.post','sales.invoice.print') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    const order = await confirmed();
    posted = (await poster.post(
      f.cashier,
      randomUUID(),
      order.id,
      { expected_version: order.version_no },
      f.context,
    )) as typeof posted;
  }, 60000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 penjualan yang belum diposting tidak bisa dicetak', async () => {
    const draft = await confirmed();
    await expect(print(draft.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('02 cetakan pertama adalah asli, isinya dari faktur di server', async () => {
    const before = await money();
    const receipt = await print(posted.id);
    expect(receipt).toMatchObject({
      copy_no: 1,
      reprint: false,
      layout: 'THERMAL_80',
      invoice: { id: posted.invoice.id, document_no: posted.invoice.document_no },
      totals: { total: posted.grand_total, remaining: posted.grand_total, paid: '0.00' },
      payments: [],
    });
    expect(receipt.lines.length).toBeGreaterThan(0);
    expect(receipt.store.branch_name.length).toBeGreaterThan(0);
    expect(await money()).toEqual(before);
    const audit = await sql<{ action: string }>`SELECT action FROM audit_logs
      WHERE company_id=${f.company} AND entity_id=${posted.invoice.id}
        AND action LIKE 'sales.invoice.%print%'`.execute(f.db);
    expect(audit.rows.map((r) => r.action)).toEqual(['sales.invoice.printed']);
  });

  it('03 cetak ulang menjadi salinan ke-2 dengan alasan, nomor faktur tetap', async () => {
    const receipt = await print(posted.id, { reason: '  kertas  macet ' });
    expect(receipt).toMatchObject({
      copy_no: 2,
      reprint: true,
      invoice: { document_no: posted.invoice.document_no },
    });
    const row = (
      await sql<{
        copy_no: number;
        reason: string | null;
      }>`SELECT copy_no,reason FROM document_prints
        WHERE company_id=${f.company} AND document_id=${posted.invoice.id} AND copy_no=2`.execute(
        f.db,
      )
    ).rows[0];
    expect(row).toEqual({ copy_no: 2, reason: 'kertas macet' });
  });

  it('04 mengulang kunci yang sama tidak menambah cetakan', async () => {
    const key = randomUUID();
    const first = await print(posted.id, {}, key);
    const again = await print(posted.id, {}, key);
    expect(again.print_id).toBe(first.print_id);
    const count = await sql<{ n: number }>`SELECT count(*)::int n FROM document_prints
      WHERE company_id=${f.company} AND document_id=${posted.invoice.id}`.execute(f.db);
    expect(count.rows[0]!.n).toBe(3);
  });

  it('05 pengguna tanpa izin cetak ditolak', async () => {
    await expect(print(posted.id, {}, randomUUID(), f.checker)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('06 riwayat cetak tidak bisa diubah atau dihapus', async () => {
    for (const statement of [
      sql`UPDATE document_prints SET copy_no=99 WHERE company_id=${f.company}`,
      sql`DELETE FROM document_prints WHERE company_id=${f.company}`,
    ])
      await expect(statement.execute(f.db)).rejects.toMatchObject({ code: '23514' });
  });
});
