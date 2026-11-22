import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesVoidService } from '../../src/modules/sales/sales-void.service.js';
import { SalesVoidAdapter } from '../../src/modules/sales/sales-void.adapter.js';

// VOID-01 (Owner decisions 2026-11-22; Lock API SAL-09; BR-00.02, BR-04.11, BR-13.03): the cashier
// requests, an independent checker approves, and activation reverses stock and receivable with
// compensating records in one transaction. Same disposable LOCAL024 database as SIP-A posting.
describe.skipIf(!process.env.LOCAL024_RUN)('VOID-01 batal penjualan yang sudah diposting', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    customer: { id: string },
    inventory: InventoryPostingService,
    poster: SalesPostService,
    voids: SalesVoidService,
    reason: string;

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
    await inventory.post(f.actor, `void-${randomUUID()}`, {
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
    return { ...o, version_no: c.version_no, line: l };
  };
  const posted = async () => {
    const order = await confirmed();
    const result = (await poster.post(
      f.cashier,
      randomUUID(),
      order.id,
      { expected_version: order.version_no },
      f.context,
    )) as { version_no: number; invoice: { id: string } };
    return { ...order, version_no: result.version_no, invoice: result.invoice };
  };
  const request = (orderId: string, version: number, body: object = {}, key = randomUUID()) =>
    voids.request(
      f.cashier,
      key,
      orderId,
      { expected_version: version, reason_code_id: reason, ...body },
      f.context,
    ) as Promise<{ id: string; status: string; approval: { id: string } }>;
  const approve = (actor: typeof f.checker, requestId: string, action = 'APPROVE') =>
    f.actions.record(actor, requestId, randomUUID(), {
      action: action as 'APPROVE',
      expectedVersion: 1,
      ...(action === 'APPROVE' ? {} : { comment: 'Uji batal ditolak' }),
    });
  const balance = async (line: { sku_id: string; stock_location_id: string }) =>
    (
      await sql<{ qty: string }>`SELECT qty_balance::text qty FROM stock_balances
        WHERE company_id=${f.company} AND sku_id=${line.sku_id}::uuid
          AND stock_location_id=${line.stock_location_id}::uuid`.execute(f.db)
    ).rows[0]!.qty;
  const state = async (orderId: string, invoiceId: string) =>
    (
      await sql<{
        order_status: string;
        invoice_status: string;
        ar: string;
      }>`SELECT (SELECT status FROM sales_orders WHERE id=${orderId}::uuid) order_status,
          (SELECT status FROM sales_invoices WHERE id=${invoiceId}::uuid) invoice_status,
          (SELECT coalesce(sum(amount_delta),0)::text FROM receivable_ledger
            WHERE sales_invoice_id=${invoiceId}::uuid) ar`.execute(f.db)
    ).rows[0]!;

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    customer = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Pelanggan Umum batal' }),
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
    voids = new SalesVoidService(
      f.db,
      f.writer.access,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      inventory,
      f.requests,
    );
    new SalesVoidAdapter(f.registry, voids).onModuleInit();
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('sales.order.post','sales.order.void') ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${reason},${f.company},'sales.void','SALAH_INPUT','Salah input transaksi',${f.actor.userId})`.execute(
      f.db,
    );
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'sales','sales.order.void','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
  }, 90000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 penjualan yang belum diposting tidak bisa diajukan batal', async () => {
    const draft = await confirmed();
    await expect(request(draft.id, draft.version_no)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });

  it('02 pengajuan saja tidak mengubah penjualan, stok atau piutang', async () => {
    const sale = await posted();
    const stock = await balance(sale.line);
    const r = await request(sale.id, sale.version_no, { note: 'Salah ketik jumlah' });
    expect(r).toMatchObject({ status: 'REQUESTED', refund_amount: '0.00' });
    expect(await state(sale.id, sale.invoice.id)).toMatchObject({
      order_status: 'POSTED',
      invoice_status: 'POSTED',
    });
    expect(await balance(sale.line)).toBe(stock);
    // A second request while the first waits for the checker is refused.
    await expect(request(sale.id, sale.version_no)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    // The cashier who asked cannot approve.
    await expect(approve(f.cashier, r.approval.id)).rejects.toBeTruthy();
    expect((await state(sale.id, sale.invoice.id)).order_status).toBe('POSTED');
  });

  it('03 disetujui pemeriksa: stok kembali, faktur dibalik, piutang nol, pesanan VOID', async () => {
    const sale = await posted();
    const before = await balance(sale.line);
    const r = await request(sale.id, sale.version_no);
    await approve(f.checker, r.approval.id);
    expect(await state(sale.id, sale.invoice.id)).toEqual({
      order_status: 'VOID',
      invoice_status: 'REVERSED',
      ar: '0.00',
    });
    const returned = (
      await sql<{ qty: string }>`SELECT (sum(l.qty_delta_base))::text qty FROM inventory_ledger l
        JOIN inventory_postings p ON p.company_id=l.company_id AND p.id=l.inventory_posting_id
        WHERE p.company_id=${f.company} AND p.reference_id=${r.id}::uuid AND p.posting_type='REVERSAL'`.execute(
        f.db,
      )
    ).rows[0]!.qty;
    expect(Number(returned)).toBeGreaterThan(0);
    expect(Number(await balance(sale.line))).toBe(Number(before) + Number(returned));
    const evidence = await sql<{ action: string }>`SELECT action FROM audit_logs
      WHERE company_id=${f.company} AND action IN ('sales.order.void_requested','sales.order.voided','sales.invoice.reversed')
        AND (entity_id=${sale.id}::uuid OR entity_id=${sale.invoice.id}::uuid OR entity_id=${r.id}::uuid)
      ORDER BY created_at`.execute(f.db);
    expect(evidence.rows.map((row) => row.action).sort()).toEqual([
      'sales.invoice.reversed',
      'sales.order.void_requested',
      'sales.order.voided',
    ]);
    const event = await sql<{ n: number }>`SELECT count(*)::int n FROM outbox_events
      WHERE company_id=${f.company} AND event_type='sale.voided' AND aggregate_id=${sale.id}::uuid`.execute(
      f.db,
    );
    expect(event.rows[0]!.n).toBe(1);
    // A voided sale is final: no second void, no receipt print, no edit.
    await expect(request(sale.id, sale.version_no + 1)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });

  it('04 ditolak pemeriksa: penjualan tetap; pengajuan baru boleh dibuat', async () => {
    const sale = await posted();
    const first = await request(sale.id, sale.version_no);
    await approve(f.checker, first.approval.id, 'REJECT');
    expect((await state(sale.id, sale.invoice.id)).order_status).toBe('POSTED');
    const second = await request(sale.id, sale.version_no);
    expect(second.id).not.toBe(first.id);
    const rows = await sql<{ status: string }>`SELECT status FROM sales_order_voids
      WHERE sales_order_id=${sale.id}::uuid ORDER BY requested_at`.execute(f.db);
    expect(rows.rows.map((row) => row.status)).toEqual(['LAPSED', 'REQUESTED']);
  });

  it('05 mengulang kunci yang sama tidak membuat pengajuan kedua', async () => {
    const sale = await posted();
    const key = randomUUID();
    const first = await request(sale.id, sale.version_no, {}, key);
    const again = await request(sale.id, sale.version_no, {}, key);
    expect(again.id).toBe(first.id);
  });

  it('06 alasan wajib dari modul sales.void; pengguna tanpa izin ditolak', async () => {
    const sale = await posted();
    await expect(
      request(sale.id, sale.version_no, { reason_code_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      voids.request(
        f.checker,
        randomUUID(),
        sale.id,
        { expected_version: sale.version_no, reason_code_id: reason },
        f.context,
      ),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('07 database menolak jalan pintas: VOID, REVERSED atau hapus tanpa saksi', async () => {
    const sale = await posted();
    for (const statement of [
      sql`UPDATE sales_orders SET status='VOID',version_no=version_no+1 WHERE id=${sale.id}::uuid`,
      sql`UPDATE sales_invoices SET status='REVERSED',version_no=version_no+1 WHERE id=${sale.invoice.id}::uuid`,
      sql`DELETE FROM sales_order_voids WHERE company_id=${f.company}`,
      sql`UPDATE sales_order_voids SET status='POSTED' WHERE company_id=${f.company} AND status='REQUESTED'`,
    ])
      await expect(statement.execute(f.db)).rejects.toMatchObject({ code: '23514' });
  });
});
