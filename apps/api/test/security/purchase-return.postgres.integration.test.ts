import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import type { Pool } from 'pg';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PurchasingRecord } from '../../src/modules/purchasing/purchasing-kernel.service.js';
import { PurchaseReturnService } from '../../src/modules/purchasing/purchase-return.service.js';
import { PurchaseReturnApprovalAdapter } from '../../src/modules/purchasing/purchase-return-approval.adapter.js';
import { SupplierPaymentService } from '../../src/modules/purchasing/supplier-payment.service.js';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';

// AP-03 (Owner 2026-12-04 no.2; PRD-PUR-007, BR-08.09, PUR-16/17): a purchase return moves no
// stock when requested; dispatch issues stock once and either shrinks what can still be billed or
// reduces the payable of the posted invoice at the invoice price.
const enabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
describe.skipIf(!enabled)('AP-03 retur pembelian', () => {
  let db: Database, pool: Pool, f: PurchasingFixture, returns: PurchaseReturnService;
  beforeAll(() => {
    if (!process.env.DATABASE_URL)
      throw new Error('Explicit migrated isolated PostgreSQL target required');
    pool = createPool(process.env.DATABASE_URL);
    db = createDatabase(pool);
  });
  beforeEach(async () => {
    f = await purchasingFixture(pool, db);
    returns = new PurchaseReturnService(
      f.kernel,
      f.receipts,
      f.physicalReturn,
      f.inventory,
      f.requests,
    );
    new PurchaseReturnApprovalAdapter(f.registry, returns).onModuleInit();
  }, 60_000);
  afterAll(async () => {
    await db?.destroy();
  });

  async function received() {
    const po = await f.order(['10']);
    const gr = await f.receive(po, ['10']);
    return { po, gr, line: (gr.lines as PurchasingRecord[])[0]!.id as string };
  }
  const request = (gr: PurchasingRecord, line: string, qty: string, key = randomUUID()) =>
    returns.create(f.maker, key, {
      goods_receipt_id: gr.id as string,
      reason_code_id: f.reason,
      notes: 'Barang cacat',
      lines: [{ goods_receipt_item_id: line, qty_base: qty }],
    });
  const approved = async (asked: PurchasingRecord) => {
    await f.approve((asked.approval_request_id as string) ?? '');
    return asked.id as string;
  };
  const invoice = (po: PurchasingRecord, line: string, no: string, qty = '10') =>
    f.invoices.create(f.maker, randomUUID(), {
      supplier_id: f.supplier,
      purchase_order_id: po.id as string,
      branch_id: f.branch,
      supplier_invoice_no: no,
      invoice_date: '2026-11-01',
      due_date: '2026-12-01',
      lines: [
        {
          goods_receipt_item_id: line,
          qty_base: qty,
          unit_price: '10',
          tax_amount: '0',
          description: 'AP-03',
        },
      ],
    });
  const payable = async (id: string) =>
    (
      await sql<{
        paid: string;
        remaining: string;
        ledger: string;
      }>`SELECT paid_amount_cache::text paid,remaining_amount_cache::text remaining,
          (SELECT sum(amount_delta) FROM payable_ledger l WHERE l.supplier_invoice_id=i.id)::text ledger
        FROM supplier_invoices i WHERE id=${id}::uuid`.execute(db)
    ).rows[0]!;

  it('01 belum ditagih: permintaan tidak mengubah stok; kirim mengurangi stok dan sisa yang bisa ditagih', async () => {
    const { po, gr, line } = await received();
    expect(await f.effect(gr)).toBe('10.0000');
    await expect(request(gr, line, '11')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      returns.create(f.checker, randomUUID(), {
        goods_receipt_id: gr.id as string,
        reason_code_id: f.reason,
        notes: 'x',
        lines: [{ goods_receipt_item_id: line, qty_base: '1' }],
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const key = randomUUID();
    const asked = await request(gr, line, '3', key);
    expect(asked).toMatchObject({ status: 'REQUESTED', version_no: 1, return_value: '30.00' });
    expect(await request(gr, line, '3', key)).toEqual(asked);
    expect(await f.effect(gr)).toBe('10.0000');
    // A live request holds its quantity.
    await expect(request(gr, line, '8')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    // Owner 2026-12-05: nothing is sent before the Pemeriksa approves; the maker cannot approve.
    expect(asked).toMatchObject({ approval_status: 'PENDING' });
    await expect(
      returns.dispatch(f.maker, asked.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      f.actions.record(f.maker, asked.approval_request_id as string, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
        comment: null,
      }),
    ).rejects.toBeDefined();
    await approved(asked);
    expect(await f.effect(gr)).toBe('10.0000');
    await expect(
      returns.dispatch(f.maker, asked.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const sendKey = randomUUID();
    const sent = await returns.dispatch(f.maker, asked.id as string, sendKey, 2);
    expect(sent).toMatchObject({
      status: 'DISPATCHED',
      settlement_type: 'NOT_INVOICED',
      offset_amount: '0.00',
      version_no: 3,
    });
    expect(await returns.dispatch(f.maker, asked.id as string, sendKey, 2)).toEqual(sent);
    await expect(
      returns.dispatch(f.maker, asked.id as string, randomUUID(), 3),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.effect(gr)).toBe('7.0000');
    // Only the 7 kept can still be billed.
    await expect(invoice(po, line, 'AP3-TOO-MUCH')).rejects.toBeDefined();
    expect(await invoice(po, line, 'AP3-OK', '7')).toMatchObject({ match_status: 'MATCHED' });
    // The database keeps the request facts.
    await expect(
      sql`UPDATE purchase_return_items SET qty_base=1 WHERE purchase_return_id=${asked.id as string}::uuid`.execute(
        db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM purchase_returns WHERE id=${asked.id as string}::uuid`.execute(db),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('02 sudah ditagih dan dibukukan: kirim memotong hutang tagihan sebesar harga tagihan', async () => {
    const { po, gr, line } = await received();
    const inv = await invoice(po, line, 'AP3-POSTED');
    await f.invoices.post(f.maker, inv.id as string, randomUUID(), 1);
    const asked = await request(gr, line, '4');
    await approved(asked);
    const sent = await returns.dispatch(f.maker, asked.id as string, randomUUID(), 2);
    expect(sent).toMatchObject({
      status: 'DISPATCHED',
      settlement_type: 'PAYABLE_OFFSET',
      offset_amount: '40.00',
    });
    expect(await f.effect(gr)).toBe('6.0000');
    expect(await payable(inv.id as string)).toEqual({
      paid: '40.00',
      remaining: '60.00',
      ledger: '60.00',
    });
    // Nothing more can be billed for this receipt line.
    await expect(invoice(po, line, 'AP3-MORE', '1')).rejects.toBeDefined();
  });

  it('03 tagihan sudah lunas: kirim ditolak, stok dan hutang tidak bergerak', async () => {
    const { po, gr, line } = await received();
    const inv = await invoice(po, line, 'AP3-PAID');
    await f.invoices.post(f.maker, inv.id as string, randomUUID(), 1);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.makerRole},id,'ALLOW',${f.maker.userId} FROM permissions
      WHERE code LIKE 'payable.payment.%' ON CONFLICT DO NOTHING`.execute(db);
    const transfer = randomUUID(),
      bank = randomUUID();
    await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
      VALUES(${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',${f.maker.userId})`.execute(
      db,
    );
    await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
      VALUES(${bank},${f.company},'BCA','BCA Toko','•••• 0000','Toko uji',${f.maker.userId})`.execute(
      db,
    );
    const payments = new SupplierPaymentService(f.kernel);
    const pay = await payments.create(f.maker, randomUUID(), {
      branch_id: f.branch,
      supplier_id: f.supplier,
      payment_method_id: transfer,
      bank_id: bank,
      reference_no: 'LUNAS 01',
      allocations: [{ supplier_invoice_id: inv.id as string, amount: '100' }],
    });
    await payments.post(f.maker, pay.id as string, randomUUID(), 1);
    const asked = await request(gr, line, '2');
    await approved(asked);
    await expect(
      returns.dispatch(f.maker, asked.id as string, randomUUID(), 2),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await f.effect(gr)).toBe('10.0000');
    expect(await payable(inv.id as string)).toEqual({
      paid: '100.00',
      remaining: '0.00',
      ledger: '0.00',
    });
    expect(await returns.detail(f.maker, asked.id as string)).toMatchObject({
      status: 'APPROVED',
    });
    expect(((await returns.list(f.maker)) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('04 ditolak Pemeriksa: jumlah dilepas, retur bisa dibatalkan; disetujui belum dikirim juga bisa', async () => {
    const { gr, line } = await received();
    const asked = await request(gr, line, '6');
    await expect(request(gr, line, '5')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      returns.cancel(f.maker, asked.id as string, randomUUID(), 1),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await f.approve(asked.approval_request_id as string, 'REJECT');
    // The rejected request no longer holds its quantity.
    const other = await request(gr, line, '5');
    expect(await returns.cancel(f.maker, asked.id as string, randomUUID(), 1)).toMatchObject({
      status: 'CANCELLED',
    });
    await approved(other);
    expect(await returns.cancel(f.maker, other.id as string, randomUUID(), 2)).toMatchObject({
      status: 'CANCELLED',
    });
    expect(await f.effect(gr)).toBe('10.0000');
  });
});
