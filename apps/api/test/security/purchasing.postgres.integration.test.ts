import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { PurchasingRecord } from '../../src/modules/purchasing/purchasing-kernel.service.js';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';
const enabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
describe.skipIf(!enabled)('F4 / F4-DEC-011A canonical PostgreSQL Purchasing', () => {
  let db: Database, pool: Pool, f: PurchasingFixture;
  beforeAll(() => {
    if (!process.env.DATABASE_URL)
      throw new Error('Explicit migrated isolated PostgreSQL target required');
    pool = createPool(process.env.DATABASE_URL);
    db = createDatabase(pool);
  });
  beforeEach(async () => {
    f = await purchasingFixture(pool, db);
  }, 60_000);
  afterAll(async () => {
    await db?.destroy();
  });
  const approvalId = (counter: PurchasingRecord) =>
    (counter.approval as PurchasingRecord).id as string;
  async function posted(quantities = ['10']) {
    const po = await f.order(quantities);
    const gr = await f.receive(po, quantities);
    return { po, gr };
  }

  it('1 single-line partial reversal changes no stock before final approval', async () => {
    const { po, gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    expect(counter.status).toBe('REQUESTED');
    expect(await f.effect(gr)).toBe('10.0000');
    await f.approve(approvalId(counter));
    expect(await f.effect(gr)).toBe('8.0000');
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('PARTIAL_RECEIVED');
  });
  it('2 multi-line partial reversal retains independent source-line lineage', async () => {
    const { gr } = await posted(['10', '10']);
    const counter = await f.reverse(gr, ['2', '3']);
    await f.approve(approvalId(counter));
    expect(await f.effect(gr)).toBe('15.0000');
    const result = await f.q(
      'SELECT count(*)::int AS count FROM goods_receipt_reversal_items WHERE reversal_id=$1',
      [counter.id],
    );
    expect(result.rows[0]!.count).toBe(2);
  });
  it('3 full reversal uses the same command and leaves original GR POSTED', async () => {
    const { po, gr } = await posted(['10', '4']);
    const counter = await f.reverse(gr, ['10', '4']);
    await f.approve(approvalId(counter));
    expect(await f.effect(gr)).toBe('0.0000');
    const detail = await f.receipts.detail(f.maker, gr.id as string);
    expect(detail.status).toBe('POSTED');
    expect(detail.reversal_condition).toBe('FULLY_REVERSED');
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('APPROVED');
  });
  it('4 repeated partial documents are cumulative and individually auditable', async () => {
    const { gr } = await posted();
    const first = await f.reverse(gr, ['2']);
    await f.approve(approvalId(first));
    const second = await f.reverse(gr, ['3']);
    await f.approve(approvalId(second));
    expect(first.id).not.toBe(second.id);
    const detail = await f.receipts.detail(f.maker, gr.id as string);
    expect((detail.lines as PurchasingRecord[])[0]!.remaining_reversible_qty).toBe('5.0000');
    expect(detail.reversal_condition).toBe('PARTIALLY_REVERSED');
  });
  it('5 cumulative limit and zero quantity fail closed', async () => {
    const { gr } = await posted();
    await expect(f.reverse(gr, ['0'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const first = await f.reverse(gr, ['6']);
    await f.approve(approvalId(first));
    await expect(f.reverse(gr, ['5'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.effect(gr)).toBe('4.0000');
  });
  it('6 accepted 10, remaining 5, concurrent 4 + 4 commits only one activation', async () => {
    const { gr } = await posted();
    const prior = await f.reverse(gr, ['5']);
    await f.approve(approvalId(prior));
    const [a, b] = await Promise.all([f.reverse(gr, ['4']), f.reverse(gr, ['4'])]);
    const outcomes = await Promise.allSettled([f.approve(approvalId(a)), f.approve(approvalId(b))]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = outcomes.find((result) => result.status === 'rejected');
    expect(failure && failure.status === 'rejected' ? failure.reason : null).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(await f.effect(gr)).toBe('1.0000');
    const total = await f.q(
      "SELECT sum(i.quantity_base)::text AS qty FROM goods_receipt_reversal_items i JOIN goods_receipt_reversals r ON r.id=i.reversal_id WHERE r.goods_receipt_id=$1 AND r.status='POSTED'",
      [gr.id],
    );
    expect(total.rows[0]!.qty).toBe('9.0000');
  });
  it('7 identical request and final-approve retry return original result exactly once', async () => {
    const { gr } = await posted();
    const key = randomUUID(),
      counter = await f.reverse(gr, ['3'], key),
      actionKey = randomUUID();
    const result = await f.approve(approvalId(counter), 'APPROVE', actionKey);
    expect(await f.reverse(gr, ['3'], key)).toEqual(counter);
    expect(await f.approve(approvalId(counter), 'APPROVE', actionKey)).toEqual(result);
    expect(await f.effect(gr)).toBe('7.0000');
  });
  it('8 rejected-at-dock quantity cannot be reversed as stock-out', async () => {
    const po = await f.order();
    const gr = await f.receive(po, ['6'], ['4']);
    expect(await f.effect(gr)).toBe('6.0000');
    await expect(f.reverse(gr, ['7'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('9 original header/line quantities and posting remain byte-equivalent', async () => {
    const { gr } = await posted();
    const before = await f.q(
      'SELECT row_to_json(r)::text AS header,(SELECT jsonb_agg(to_jsonb(i) ORDER BY i.line_no) FROM goods_receipt_items i WHERE i.goods_receipt_id=r.id)::text AS lines FROM goods_receipts r WHERE r.id=$1',
      [gr.id],
    );
    const counter = await f.reverse(gr, ['2']);
    await f.approve(approvalId(counter));
    const after = await f.q(
      'SELECT row_to_json(r)::text AS header,(SELECT jsonb_agg(to_jsonb(i) ORDER BY i.line_no) FROM goods_receipt_items i WHERE i.goods_receipt_id=r.id)::text AS lines FROM goods_receipts r WHERE r.id=$1',
      [gr.id],
    );
    expect(after.rows).toEqual(before.rows);
  });
  it('10 counter posting has exact negative ledger and original posting lineage', async () => {
    const { gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    await f.approve(approvalId(counter));
    const result = await f.q(
      "SELECT p.reversal_of_id,l.qty_delta_base::text,l.sku_id,l.stock_location_id FROM inventory_postings p JOIN inventory_ledger l ON l.inventory_posting_id=p.id WHERE p.reference_type='GOODS_RECEIPT_REVERSAL' AND p.reference_id=$1",
      [counter.id],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!).toMatchObject({
      reversal_of_id: gr.inventory_posting_id,
      qty_delta_base: '-2.0000',
      sku_id: (gr.lines as PurchasingRecord[])[0]!.sku_id,
      stock_location_id: f.location,
    });
  });
  it('11 RECEIVED 10 minus 2 reopens PARTIAL_RECEIVED with net cache 8', async () => {
    const { po, gr } = await posted();
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('RECEIVED');
    const counter = await f.reverse(gr, ['2']);
    await f.approve(approvalId(counter));
    const result = await f.orders.detail(f.maker, po.id as string);
    expect(result.status).toBe('PARTIAL_RECEIVED');
    expect((result.lines as PurchasingRecord[])[0]!.received_qty_base_cache).toBe('8.0000');
  });
  it('12 prior canonical Purchase Return prevents double physical reduction', async () => {
    const { gr } = await posted();
    const line = (gr.lines as PurchasingRecord[])[0]!,
      returnId = randomUUID();
    await db.transaction().execute(async (trx) => {
      await f.physicalReturn.prepare(trx, f.maker, {
        goodsReceiptItemId: line.id as string,
        sourceDocumentId: returnId,
        quantityBase: '4',
      });
      const result = await f.inventory.postWithinTransaction(trx, f.maker, randomUUID(), {
        posting_type: 'PURCHASE_RETURN',
        movement_type: 'PURCHASE_RETURN',
        sku_id: line.sku_id as string,
        stock_location_id: f.location,
        quantity: '4',
        occurred_at: new Date().toISOString(),
        reference_type: 'PURCHASE_RETURN',
        reference_id: returnId,
        reference_line_id: line.id as string,
      });
      await f.physicalReturn.record(trx, f.maker, {
        goodsReceiptItemId: line.id as string,
        sourceDocumentId: returnId,
        inventoryPostingId: result.posting_id,
        quantityBase: '4',
      });
    });
    await expect(f.reverse(gr, ['7'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const counter = await f.reverse(gr, ['6']);
    await f.approve(approvalId(counter));
    expect(await f.effect(gr)).toBe('0.0000');
  });
  it('13 wrong source SKU/receipt line is rejected, batch lineage fails closed', async () => {
    const one = await posted(),
      two = await posted();
    await expect(
      f.receipts.requestReversal(
        f.maker,
        one.gr.id as string,
        randomUUID(),
        one.gr.version_no as number,
        f.reversalInput(two.gr, ['1']),
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const po = await f.order();
    const input = f.receiptInput(po, ['10']);
    input.lines[0]!.batch_no = 'BATCH-ORIGINAL';
    const draft = await f.receipts.create(f.maker, randomUUID(), input);
    await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
    const gr = await f.receipts.detail(f.maker, draft.id as string),
      counter = await f.reverse(gr, ['1']);
    await expect(f.approve(approvalId(counter))).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(await f.effect(gr)).toBe('10.0000');
  });
  it('14 insufficient canonical stock fails closed without negative override', async () => {
    const { gr } = await posted(),
      line = (gr.lines as PurchasingRecord[])[0]!;
    await f.inventory.post(f.maker, randomUUID(), {
      posting_type: 'PURCHASE_RETURN',
      movement_type: 'PURCHASE_RETURN',
      sku_id: line.sku_id as string,
      stock_location_id: f.location,
      quantity: '9',
      occurred_at: new Date().toISOString(),
      reference_type: 'TEST_DOWNSTREAM',
      reference_id: randomUUID(),
    });
    const counter = await f.reverse(gr, ['2']);
    await expect(f.approve(approvalId(counter))).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    expect(await f.effect(gr)).toBe('1.0000');
  });
  it.each(['REJECT', 'RETURN'] as const)(
    '15 %s creates zero reversal stock effect',
    async (action) => {
      const { gr } = await posted();
      const counter = await f.reverse(gr, ['2']);
      await f.approve(approvalId(counter), action);
      expect(await f.effect(gr)).toBe('10.0000');
      expect(
        (
          await f.q(
            "SELECT count(*)::int AS count FROM inventory_postings WHERE reference_type='GOODS_RECEIPT_REVERSAL' AND reference_id=$1",
            [counter.id],
          )
        ).rows[0]!.count,
      ).toBe(0);
    },
  );
  it('16 domain audit and transactional outbox commit with activation', async () => {
    const { gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    await f.approve(approvalId(counter));
    const audit = await f.q(
      "SELECT count(*)::int AS count FROM audit_logs WHERE company_id=$1 AND entity_id=$2 AND action='purchase.receipt.reversed'",
      [f.company, counter.id],
    );
    const outbox = await f.q(
      "SELECT count(*)::int AS count FROM outbox_events WHERE company_id=$1 AND aggregate_id=$2 AND event_type='purchase.receipt.reversed'",
      [f.company, counter.id],
    );
    expect(audit.rows[0]!.count).toBe(1);
    expect(outbox.rows[0]!.count).toBe(1);
  });
  it('17 outbox failure rolls back approval/action/counter/PO/Inventory/idempotency', async () => {
    const { po, gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    const before = await f.orders.detail(f.maker, po.id as string);
    const spy = vi
      .spyOn(f.kernel.outbox, 'append')
      .mockRejectedValueOnce(new Error('deterministic outbox failure'));
    await expect(f.approve(approvalId(counter))).rejects.toThrow('deterministic outbox failure');
    spy.mockRestore();
    expect(await f.effect(gr)).toBe('10.0000');
    expect(await f.orders.detail(f.maker, po.id as string)).toEqual(before);
    expect(
      (await f.q('SELECT status FROM goods_receipt_reversals WHERE id=$1', [counter.id])).rows[0]!
        .status,
    ).toBe('REQUESTED');
    expect(
      (await f.q('SELECT status FROM approval_requests WHERE id=$1', [approvalId(counter)]))
        .rows[0]!.status,
    ).toBe('PENDING');
    expect(
      (
        await f.q(
          'SELECT count(*)::int AS count FROM approval_actions WHERE approval_request_id=$1',
          [approvalId(counter)],
        )
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('PO submit, approve, mark-sent, close/cancel have no stock posting', async () => {
    const po = await f.order();
    await f.orders.markSent(
      f.maker,
      po.id as string,
      randomUUID(),
      po.version_no as number,
      'TEST-MAIL',
      null,
    );
    await f.orders.cancel(
      f.maker,
      po.id as string,
      randomUUID(),
      po.version_no as number,
      'Test withdrawal',
    );
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM inventory_postings WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('RETURN atomically projects PO; resubmit supersedes immutable old snapshot', async () => {
    const approved = await f.order();
    const originalLines = approved.lines as PurchasingRecord[];
    const draft = await f.orders.save(f.maker, randomUUID(), {
      warehouse_id: f.warehouse,
      supplier_id: f.supplier,
      order_date: '2026-10-07',
      expected_date: null,
      currency_code: 'IDR',
      payment_term_days: 0,
      notes: null,
      lines: originalLines.map((line) => ({
        sku_id: line.sku_id as string,
        sku_unit_id: line.sku_unit_id as string,
        qty: '10',
        unit_price: '10',
        discount_amount: '0',
        tax_amount: '0',
      })),
    });
    const submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1);
    const old = approvalId(submitted);
    await f.approve(old, 'RETURN');
    const returned = await f.orders.detail(f.maker, draft.id as string);
    expect(returned.status).toBe('RETURNED');
    const next = await f.orders.submit(
      f.maker,
      draft.id as string,
      randomUUID(),
      returned.version_no as number,
    );
    expect((next.approval as PurchasingRecord).supersedes_approval_request_id).toBe(old);
    expect(
      (await f.q('SELECT status FROM approval_requests WHERE id=$1', [old])).rows[0]!.status,
    ).toBe('RETURNED');
  });
  it('partial 6 then 4 reconciles ledger and per-line PO progress', async () => {
    const po = await f.order();
    await f.receive(po, ['6']);
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('PARTIAL_RECEIVED');
    const second = await f.receive(po, ['4']);
    expect(await f.effect(second)).toBe('10.0000');
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('RECEIVED');
  });
  it('two concurrent receipts cannot over-receive without effective configuration', async () => {
    const po = await f.order();
    const a = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['6'])),
      b = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['6']));
    const results = await Promise.allSettled([
      f.receipts.post(f.maker, a.id as string, randomUUID(), 1),
      f.receipts.post(f.maker, b.id as string, randomUUID(), 1),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const detail = await f.orders.detail(f.maker, po.id as string);
    expect((detail.lines as PurchasingRecord[])[0]!.received_qty_base_cache).toBe('6.0000');
  });
  it('non-PO has no default allowance or hidden stock activation', async () => {
    const po = await f.order();
    const input = f.receiptInput(po, ['1']);
    input.purchase_order_id = null;
    input.reason_code_id = f.reason;
    input.reference = 'TEST';
    input.lines[0]!.purchase_order_item_id = null;
    await expect(f.receipts.create(f.maker, randomUUID(), input)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM inventory_postings WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('DENY scope defeats ALLOW for maker and checker', async () => {
    const { gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    await f.q(
      "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'WAREHOUSE',$3,'DENY',$2),($1,$4,'WAREHOUSE',$3,'DENY',$2)",
      [f.company, f.maker.userId, f.warehouse, f.checker.userId],
    );
    await expect(f.reverse(gr, ['1'])).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(f.approve(approvalId(counter))).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
  });
  it('maker cannot self-approve even with checker role and approval permission', async () => {
    const { gr } = await posted();
    const counter = await f.reverse(gr, ['2']);
    await f.q(
      "INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES($1,$2,$3,now()-interval '1 day',$2)",
      [f.company, f.maker.userId, f.checkerRole],
    );
    await expect(
      f.actions.record(f.maker, approvalId(counter), randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await f.effect(gr)).toBe('10.0000');
  });
  it('session revocation blocks command and replay', async () => {
    const { gr } = await posted();
    const key = randomUUID();
    await f.reverse(gr, ['2'], key);
    await f.q(
      "UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revoked_by=$2,revocation_reason='TEST' WHERE id=$1",
      [f.maker.sessionId, f.maker.userId],
    );
    await expect(f.reverse(gr, ['2'], key)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
  });
  it('wrong warehouse location and tampered PO SKU cannot enter GR', async () => {
    const po = await f.order();
    const input = f.receiptInput(po, ['1']);
    input.lines[0]!.sku_id = randomUUID();
    await expect(f.receipts.create(f.maker, randomUUID(), input)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    const wrong = f.receiptInput(po, ['1']);
    wrong.lines[0]!.stock_location_id = randomUUID();
    await expect(f.receipts.create(f.maker, randomUUID(), wrong)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });
  it('native database rejects mutation of posted GR and counter evidence', async () => {
    const { gr } = await posted();
    await expect(
      f.q('UPDATE goods_receipt_items SET accepted_qty_base=1 WHERE goods_receipt_id=$1', [gr.id]),
    ).rejects.toMatchObject({ code: '23514' });
    const counter = await f.reverse(gr, ['2']);
    await f.approve(approvalId(counter));
    await expect(
      f.q("UPDATE goods_receipt_reversals SET reason='rewrite' WHERE id=$1", [counter.id]),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('number allocation is concurrent, audited and missing config fails closed', async () => {
    const values = await Promise.all(
      Array.from({ length: 8 }, () =>
        db
          .transaction()
          .execute((trx) =>
            f.numbers.allocate(trx, f.maker, f.branch, 'PURCHASE_ORDER', randomUUID()),
          ),
      ),
    );
    expect(new Set(values).size).toBe(8);
    await expect(
      db
        .transaction()
        .execute((trx) => f.numbers.allocate(trx, f.maker, f.branch, 'UNCONFIGURED', randomUUID())),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  const invoiceFor = (po: PurchasingRecord, gr: PurchasingRecord, no: string, price = '10') =>
    f.invoices.create(f.maker, randomUUID(), {
      supplier_id: f.supplier,
      purchase_order_id: po.id as string,
      branch_id: f.branch,
      supplier_invoice_no: no,
      invoice_date: '2026-10-07',
      due_date: '2026-11-06',
      lines: [
        {
          goods_receipt_item_id: (gr.lines as PurchasingRecord[])[0]!.id as string,
          qty_base: '10',
          unit_price: price,
          tax_amount: '0',
          description: 'F4 test',
        },
      ],
    });
  const payable = async (id: string) =>
    (
      await sql<{
        status: string;
        remaining: string | null;
        ledger: string;
        entries: number;
      }>`SELECT i.status,i.remaining_amount_cache::text remaining,
          (SELECT coalesce(sum(amount_delta),0) FROM payable_ledger l WHERE l.supplier_invoice_id=i.id)::text ledger,
          (SELECT count(*) FROM payable_ledger l WHERE l.supplier_invoice_id=i.id)::int entries
        FROM supplier_invoices i WHERE i.id=${id}::uuid`.execute(db)
    ).rows[0]!;
  it('AP-01 tagihan cocok: dibukukan jadi hutang supplier, stok tidak berubah, ulang aman', async () => {
    const { po, gr } = await posted();
    const before = await f.effect(gr);
    const invoice = await invoiceFor(po, gr, 'TEST-INVOICE');
    expect(invoice).toMatchObject({ match_status: 'MATCHED', status: 'DRAFT' });
    expect(await payable(invoice.id as string)).toEqual({
      status: 'DRAFT',
      remaining: null,
      ledger: '0',
      entries: 0,
    });
    await expect(
      f.invoices.post(f.checker, invoice.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      f.invoices.post(f.maker, invoice.id as string, randomUUID(), 2),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const key = randomUUID();
    const done = await f.invoices.post(f.maker, invoice.id as string, key, 1);
    expect(done).toMatchObject({
      status: 'POSTED',
      version_no: 2,
      original_amount: '100.00',
      remaining_amount_cache: '100.00',
    });
    expect(await f.invoices.post(f.maker, invoice.id as string, key, 1)).toEqual(done);
    await expect(
      f.invoices.post(f.maker, invoice.id as string, randomUUID(), 2),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await payable(invoice.id as string)).toEqual({
      status: 'POSTED',
      remaining: '100.00',
      ledger: '100.00',
      entries: 1,
    });
    expect(await f.effect(gr)).toBe(before);
    expect(await f.invoices.detail(f.maker, invoice.id as string)).toMatchObject({
      status: 'POSTED',
      payable_balance: '100.00',
    });
    // The database refuses shortcuts: ledger and invoice facts are immutable.
    await expect(
      sql`UPDATE payable_ledger SET amount_delta=1 WHERE supplier_invoice_id=${invoice.id as string}::uuid`.execute(
        db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE supplier_invoices SET original_amount=1 WHERE id=${invoice.id as string}::uuid`.execute(
        db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE supplier_invoices SET remaining_amount_cache=50,paid_amount_cache=50,version_no=version_no+1
        WHERE id=${invoice.id as string}::uuid`.execute(db),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('AP-01 tagihan tidak cocok: menunggu Pemeriksa; ditolak kembali draf; disetujui baru jadi hutang', async () => {
    const { po, gr } = await posted();
    const invoice = await invoiceFor(po, gr, 'TEST-MISMATCH', '11');
    expect(invoice.match_status).toBe('MISMATCH');
    const asked = await f.invoices.post(f.maker, invoice.id as string, randomUUID(), 1);
    expect(asked).toMatchObject({ status: 'PENDING_APPROVAL' });
    expect(await payable(invoice.id as string)).toMatchObject({ entries: 0 });
    await expect(
      f.invoices.post(f.maker, invoice.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    // The maker cannot approve its own request.
    await expect(
      f.actions.record(f.maker, (asked.approval as PurchasingRecord).id as string, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
        comment: null,
      }),
    ).rejects.toBeDefined();
    await f.approve((asked.approval as PurchasingRecord).id as string, 'REJECT');
    expect(await payable(invoice.id as string)).toMatchObject({ entries: 0 });
    const again = await f.invoices.post(f.maker, invoice.id as string, randomUUID(), 1);
    expect(again).toMatchObject({ status: 'PENDING_APPROVAL', version_no: 2 });
    await f.approve((again.approval as PurchasingRecord).id as string);
    expect(await payable(invoice.id as string)).toEqual({
      status: 'POSTED',
      remaining: '110.00',
      ledger: '110.00',
      entries: 1,
    });
    const audit = await sql<{
      action: string;
    }>`SELECT action FROM audit_logs WHERE entity_id=${invoice.id}::uuid ORDER BY created_at`.execute(
      db,
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['supplier.invoice.approval_requested', 'supplier.invoice.posted']),
    );
  });
  it('posted reversal cannot be made negative by native cumulative evidence insertion', async () => {
    const { gr } = await posted();
    const line = (gr.lines as PurchasingRecord[])[0]!;
    await expect(
      db.transaction().execute(async (trx) => {
        await sql`INSERT INTO purchase_return_physical_evidence(id,company_id,goods_receipt_item_id,source_document_id,inventory_posting_id,quantity_base,created_by) VALUES(${randomUUID()},${f.company},${line.id},${randomUUID()},${gr.inventory_posting_id},11,${f.maker.userId})`.execute(
          trx,
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('RETURN projection rolls back with the generic decision when outbox fails', async () => {
    const draft = await f.draftOrder(),
      submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
      request = approvalId(submitted);
    const spy = vi
      .spyOn(f.kernel.outbox, 'append')
      .mockRejectedValueOnce(new Error('RETURN outbox failure'));
    try {
      await expect(f.approve(request, 'RETURN')).rejects.toThrow('RETURN outbox failure');
    } finally {
      spy.mockRestore();
    }
    expect((await f.orders.detail(f.maker, draft.id as string)).status).toBe('REQUESTED');
    expect(
      (await f.q('SELECT status FROM approval_requests WHERE id=$1', [request])).rows[0]!.status,
    ).toBe('PENDING');
    expect(
      (
        await f.q(
          'SELECT count(*)::int AS count FROM approval_actions WHERE approval_request_id=$1',
          [request],
        )
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('REJECT stays terminal without auto-cancelling PO; explicit cancel is separate', async () => {
    const draft = await f.draftOrder(),
      submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
      request = approvalId(submitted);
    await f.approve(request, 'REJECT');
    const result = await f.orders.detail(f.maker, draft.id as string);
    expect(result.status).toBe('REQUESTED');
    await f.orders.cancel(
      f.maker,
      draft.id as string,
      randomUUID(),
      result.version_no as number,
      'Rejected commitment withdrawn',
    );
    expect(
      (await f.q('SELECT status FROM approval_requests WHERE id=$1', [request])).rows[0]!.status,
    ).toBe('REJECTED');
  });
  it('pending PO cancellation records canonical CANCEL under domain authority', async () => {
    const draft = await f.draftOrder(),
      submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
      request = approvalId(submitted);
    await f.orders.cancel(
      f.maker,
      draft.id as string,
      randomUUID(),
      submitted.version_no as number,
      'Withdraw before receipt',
    );
    expect(
      (await f.q('SELECT status FROM approval_requests WHERE id=$1', [request])).rows[0]!.status,
    ).toBe('CANCELLED');
    expect(
      (
        await f.q(
          'SELECT action,actor_role_id FROM approval_actions WHERE approval_request_id=$1',
          [request],
        )
      ).rows[0]!,
    ).toMatchObject({ action: 'CANCEL', actor_role_id: f.makerRole });
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM inventory_postings WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('mark-sent retry has one evidence; distinct resend preserves APPROVED', async () => {
    const po = await f.order(),
      key = randomUUID(),
      result = await f.orders.markSent(
        f.maker,
        po.id as string,
        key,
        po.version_no as number,
        'FIRST',
        null,
      );
    expect(
      await f.orders.markSent(
        f.maker,
        po.id as string,
        key,
        po.version_no as number,
        'FIRST',
        null,
      ),
    ).toEqual(result);
    await f.orders.markSent(
      f.maker,
      po.id as string,
      randomUUID(),
      po.version_no as number,
      'SECOND',
      null,
    );
    const detail = await f.orders.detail(f.maker, po.id as string);
    expect(detail.status).toBe('APPROVED');
    expect(detail.version_no).toBe(po.version_no);
    expect(
      (
        await f.q(
          'SELECT count(*)::int AS count FROM purchase_order_communications WHERE purchase_order_id=$1',
          [po.id],
        )
      ).rows[0]!.count,
    ).toBe(2);
  });
  it('downstream draft blocks cancellation; close preserves open quantity and terminal stock', async () => {
    const po = await f.order(),
      draft = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['6']));
    await expect(
      f.orders.cancel(
        f.maker,
        po.id as string,
        randomUUID(),
        po.version_no as number,
        'No destructive cancellation',
      ),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
    const partial = await f.orders.detail(f.maker, po.id as string);
    await f.orders.close(
      f.maker,
      po.id as string,
      randomUUID(),
      partial.version_no as number,
      'Abandon remaining 4',
    );
    const closed = await f.orders.detail(f.maker, po.id as string);
    expect(closed.status).toBe('CLOSED');
    expect((closed.lines as PurchasingRecord[])[0]!.received_qty_base_cache).toBe('6.0000');
    await expect(f.receive(po, ['4'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('missing approval policy and self-approval policy cannot silently submit', async () => {
    const draft = await f.draftOrder();
    await f.q(
      "UPDATE approval_policies SET active=false WHERE company_id=$1 AND action_code='purchase.order.approve'",
      [f.company],
    );
    await expect(
      f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect((await f.orders.detail(f.maker, draft.id as string)).status).toBe('DRAFT');
    await f.q(
      "UPDATE approval_policies SET active=true WHERE company_id=$1 AND action_code='purchase.order.approve'",
      [f.company],
    );
    await f.q(
      "UPDATE approval_policy_steps SET allow_self_approval=true WHERE approval_policy_id IN (SELECT id FROM approval_policies WHERE company_id=$1 AND action_code='purchase.order.approve')",
      [f.company],
    );
    await expect(
      f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it('idempotency key cannot authorize a different reversal body', async () => {
    const { gr } = await posted(),
      key = randomUUID();
    await f.reverse(gr, ['2'], key);
    await expect(f.reverse(gr, ['3'], key)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await f.effect(gr)).toBe('10.0000');
  });
  it('supplier document duplicate fails before a second stock effect', async () => {
    const po = await f.order(),
      input = f.receiptInput(po, ['1']);
    await f.receipts.create(f.maker, randomUUID(), input);
    await expect(f.receipts.create(f.maker, randomUUID(), input)).rejects.toMatchObject({
      code: '23505',
    });
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM inventory_postings WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
  });
  it('all rejected receipt posts immutable inspection evidence with zero stock-in', async () => {
    const po = await f.order(),
      gr = await f.receive(po, ['0'], ['10']);
    expect(gr.status).toBe('POSTED');
    expect(gr.inventory_posting_id).toBeNull();
    expect(await f.effect(gr)).toBe('0');
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('APPROVED');
    await expect(f.reverse(gr, ['1'])).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect((gr.discrepancies as PurchasingRecord[])[0]!.category).toBe('REJECTED');
  });
  it('accepted damage and rejected quantities have separate evidence and non-sellable custody', async () => {
    const quarantine = randomUUID();
    await f.q(
      "INSERT INTO stock_locations(id,company_id,branch_id,location_type,code,name,sellable,created_by) VALUES($1,$2,$3,'QUARANTINE','F4-QUARANTINE','F4 quarantine',false,$4)",
      [quarantine, f.company, f.branch, f.maker.userId],
    );
    const po = await f.order(),
      input = f.receiptInput(po, ['6'], ['4']);
    input.lines[0]!.condition = 'DAMAGED';
    input.lines[0]!.stock_location_id = quarantine;
    const draft = await f.receipts.create(f.maker, randomUUID(), input);
    await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
    const detail = await f.receipts.detail(f.maker, draft.id as string);
    expect((detail.discrepancies as PurchasingRecord[]).map((row) => row.category).sort()).toEqual([
      'DAMAGED',
      'REJECTED',
    ]);
    const stock = await f.q(
      'SELECT b.qty_balance::text AS qty,l.sellable FROM stock_balances b JOIN stock_locations l ON l.id=b.stock_location_id WHERE b.company_id=$1 AND b.stock_location_id=$2',
      [f.company, quarantine],
    );
    expect(stock.rows[0]!).toMatchObject({ qty: '6.0000', sellable: false });
  });
  it('configured over-receipt freezes an exception proposal then posts only after approval', async () => {
    await f.q(
      "INSERT INTO purchasing_configurations(id,company_id,config_key,value_json,effective_from,created_by) VALUES($1,$2,'OVER_RECEIPT','{\"max_excess_qty_base\":\"2\"}',now()-interval '1 day',$3)",
      [randomUUID(), f.company, f.maker.userId],
    );
    const po = await f.order(),
      input = f.receiptInput(po, ['11']);
    input.reason_code_id = f.reason;
    const draft = await f.receipts.create(f.maker, randomUUID(), input),
      pending = await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
    expect(pending.status).toBe('PENDING_APPROVAL');
    expect(
      (
        await f.q('SELECT count(*)::int AS count FROM inventory_postings WHERE company_id=$1', [
          f.company,
        ])
      ).rows[0]!.count,
    ).toBe(0);
    await f.approve(approvalId(pending));
    const approved = await f.receipts.detail(f.maker, draft.id as string);
    await f.receipts.post(f.maker, draft.id as string, randomUUID(), approved.version_no as number);
    const detail = await f.receipts.detail(f.maker, draft.id as string);
    expect(await f.effect(detail)).toBe('11.0000');
    expect((detail.discrepancies as PurchasingRecord[])[0]).toMatchObject({
      category: 'OVER_RECEIPT',
      quantity_base: '1.0000',
    });
  });
  it('explicit isolated non-PO configuration still requires independent approval', async () => {
    const po = await f.order(),
      input = f.receiptInput(po, ['1']);
    input.purchase_order_id = null;
    input.reason_code_id = f.reason;
    input.reference = 'ISOLATED TEST';
    input.lines[0]!.purchase_order_item_id = null;
    await f.q(
      "INSERT INTO purchasing_configurations(id,company_id,config_key,value_json,effective_from,created_by) VALUES($1,$2,'NON_PO_ALLOWANCE',$3::jsonb,now()-interval '1 day',$4)",
      [
        randomUUID(),
        f.company,
        JSON.stringify({ enabled: true, warehouse_ids: [f.warehouse], max_value: '10.00' }),
        f.maker.userId,
      ],
    );
    const draft = await f.receipts.create(f.maker, randomUUID(), input),
      pending = await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
    expect(pending.status).toBe('PENDING_APPROVAL');
    await f.approve(approvalId(pending));
    const detail = await f.receipts.detail(f.maker, draft.id as string);
    await f.receipts.post(f.maker, draft.id as string, randomUUID(), detail.version_no as number);
    expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('APPROVED');
  });
  it('partial correction reconciles ledger sum to canonical physical balance', async () => {
    const { gr } = await posted(),
      counter = await f.reverse(gr, ['2.125']);
    await f.approve(approvalId(counter));
    const result = await f.q(
      'SELECT b.qty_balance::text AS balance,(SELECT sum(l.qty_delta_base)::text FROM inventory_ledger l WHERE l.company_id=b.company_id AND l.sku_id=b.sku_id AND l.stock_location_id=b.stock_location_id) AS ledger FROM stock_balances b WHERE b.company_id=$1',
      [f.company],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!).toEqual({ balance: '7.8750', ledger: '7.8750' });
  });
  it('wrong native warehouse/branch and native base-unit quantity fail without partial records', async () => {
    const draft = await f.draftOrder();
    await expect(
      f.q('UPDATE purchase_orders SET branch_id=$2 WHERE id=$1', [draft.id, randomUUID()]),
    ).rejects.toBeDefined();
    await expect(
      f.q('UPDATE purchase_order_items SET qty_base=9 WHERE purchase_order_id=$1', [draft.id]),
    ).rejects.toMatchObject({ code: '23514' });
    expect((await f.orders.detail(f.maker, draft.id as string)).version_no).toBe(1);
  });
});
