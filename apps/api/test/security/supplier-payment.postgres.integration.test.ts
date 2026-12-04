import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import type { Pool } from 'pg';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PurchasingRecord } from '../../src/modules/purchasing/purchasing-kernel.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { CashSessionCloseService } from '../../src/modules/cash-sessions/cash-session-close.service.js';
import { SupplierPaymentService } from '../../src/modules/purchasing/supplier-payment.service.js';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';

// AP-02 (Owner 2026-12-04 no.2; PUR-14/15, AC-PAYB-01-03/05): paying suppliers against posted
// invoices reduces the payable once and moves cash from the payer's own drawer or records a bank
// transfer; over-payment, stale versions and duplicate retries move nothing twice.
const enabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
describe.skipIf(!enabled)('AP-02 pembayaran supplier', () => {
  let db: Database, pool: Pool, f: PurchasingFixture, payments: SupplierPaymentService;
  let cash: string, transfer: string, bank: string;
  beforeAll(() => {
    if (!process.env.DATABASE_URL)
      throw new Error('Explicit migrated isolated PostgreSQL target required');
    pool = createPool(process.env.DATABASE_URL);
    db = createDatabase(pool);
  });
  beforeEach(async () => {
    f = await purchasingFixture(pool, db);
    payments = new SupplierPaymentService(f.kernel);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.makerRole},id,'ALLOW',${f.maker.userId} FROM permissions
      WHERE code LIKE 'payable.payment.%' ON CONFLICT DO NOTHING`.execute(db);
    cash = randomUUID();
    transfer = randomUUID();
    bank = randomUUID();
    await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
      VALUES(${cash},${f.company},'TUNAI','Tunai','CASH',${f.maker.userId}),
        (${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',${f.maker.userId})`.execute(
      db,
    );
    await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
      VALUES(${bank},${f.company},'BCA','BCA Toko','•••• 0000','Toko uji',${f.maker.userId})`.execute(
      db,
    );
  }, 60_000);
  afterAll(async () => {
    await db?.destroy();
  });

  async function postedInvoice(no: string) {
    const po = await f.order(['10']);
    const gr = await f.receive(po, ['10']);
    const invoice = await f.invoices.create(f.maker, randomUUID(), {
      supplier_id: f.supplier,
      purchase_order_id: po.id as string,
      branch_id: f.branch,
      supplier_invoice_no: no,
      invoice_date: '2026-11-01',
      due_date: '2026-12-01',
      lines: [
        {
          goods_receipt_item_id: (gr.lines as PurchasingRecord[])[0]!.id as string,
          qty_base: '10',
          unit_price: '10',
          tax_amount: '0',
          description: 'AP-02',
        },
      ],
    });
    await f.invoices.post(f.maker, invoice.id as string, randomUUID(), 1);
    return invoice.id as string;
  }
  const state = async (id: string) =>
    (
      await sql<{
        paid: string;
        remaining: string;
        ledger: string;
      }>`SELECT paid_amount_cache::text paid,remaining_amount_cache::text remaining,
          (SELECT sum(amount_delta) FROM payable_ledger l WHERE l.supplier_invoice_id=i.id)::text ledger
        FROM supplier_invoices i WHERE id=${id}::uuid`.execute(db)
    ).rows[0]!;

  it('01 transfer: dua tagihan dibayar sebagian/lunas; hutang turun sekali; ulang aman', async () => {
    const a = await postedInvoice('AP2-A'),
      b = await postedInvoice('AP2-B');
    const open = (await payments.payables(f.maker, { supplier_id: f.supplier })) as {
      items: { id: string; remaining_amount: string }[];
      total_remaining: string;
    };
    expect(open.total_remaining).toBe('200.00');
    const body = {
      branch_id: f.branch,
      supplier_id: f.supplier,
      payment_method_id: transfer,
      bank_id: bank,
      reference_no: 'TRF SUPP 01',
      allocations: [
        { supplier_invoice_id: a, amount: '100' },
        { supplier_invoice_id: b, amount: '40.50' },
      ],
    };
    await expect(payments.create(f.checker, randomUUID(), body)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      payments.create(f.maker, randomUUID(), {
        ...body,
        allocations: [{ supplier_invoice_id: a, amount: '100.01' }],
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      payments.create(f.maker, randomUUID(), { ...body, reference_no: null }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const draft = await payments.create(f.maker, randomUUID(), body);
    expect(draft).toMatchObject({ status: 'DRAFT', total_amount: '140.50', version_no: 1 });
    expect(await state(a)).toEqual({ paid: '0.00', remaining: '100.00', ledger: '100.00' });
    await expect(payments.post(f.maker, draft.id as string, randomUUID(), 2)).rejects.toMatchObject(
      { code: 'VERSION_CONFLICT' },
    );
    const key = randomUUID();
    const done = await payments.post(f.maker, draft.id as string, key, 1);
    expect(done).toMatchObject({ status: 'POSTED', version_no: 2, drawer: null });
    expect(await payments.post(f.maker, draft.id as string, key, 1)).toEqual(done);
    await expect(payments.post(f.maker, draft.id as string, randomUUID(), 2)).rejects.toMatchObject(
      { code: 'STATE_CONFLICT' },
    );
    expect(await state(a)).toEqual({ paid: '100.00', remaining: '0.00', ledger: '0.00' });
    expect(await state(b)).toEqual({ paid: '40.50', remaining: '59.50', ledger: '59.50' });
    const after = (await payments.payables(f.maker, {})) as {
      items: { id: string }[];
      total_remaining: string;
    };
    expect(after.items.map((i) => i.id)).toEqual([b]);
    expect(after.total_remaining).toBe('59.50');
    // A second payment that over-pays what is left is refused at post time.
    const late = await payments.create(f.maker, randomUUID(), {
      ...body,
      reference_no: 'TRF SUPP 02',
      allocations: [{ supplier_invoice_id: b, amount: '59.50' }],
    });
    const rival = await payments.create(f.maker, randomUUID(), {
      ...body,
      reference_no: 'TRF SUPP 03',
      allocations: [{ supplier_invoice_id: b, amount: '10' }],
    });
    await payments.post(f.maker, rival.id as string, randomUUID(), 1);
    await expect(payments.post(f.maker, late.id as string, randomUUID(), 1)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    // The same transfer reference cannot be used twice for one account.
    const dup = await payments.create(f.maker, randomUUID(), {
      ...body,
      reference_no: 'TRF SUPP 01',
      allocations: [{ supplier_invoice_id: b, amount: '1' }],
    });
    await expect(payments.post(f.maker, dup.id as string, randomUUID(), 1)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    // The database refuses shortcuts.
    await expect(
      sql`UPDATE supplier_payments SET total_amount=1,version_no=version_no+1 WHERE id=${draft.id as string}::uuid`.execute(
        db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM supplier_payment_allocations WHERE supplier_payment_id=${draft.id as string}::uuid`.execute(
        db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('02 tunai: keluar dari laci kas sendiri; tanpa laci atau uang kurang ditolak', async () => {
    const a = await postedInvoice('AP2-C');
    const body = {
      branch_id: f.branch,
      supplier_id: f.supplier,
      payment_method_id: cash,
      allocations: [{ supplier_invoice_id: a, amount: '60' }],
    };
    const draft = await payments.create(f.maker, randomUUID(), body);
    await expect(payments.post(f.maker, draft.id as string, randomUUID(), 1)).rejects.toMatchObject(
      { code: 'STATE_CONFLICT' },
    );
    const counter = randomUUID(),
      drawer = randomUUID();
    await sql`INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by)
      VALUES(${counter},${f.company},${f.branch},'K1','Kasir 1',${f.warehouse},${f.maker.userId})`.execute(
      db,
    );
    await sql`INSERT INTO cash_sessions(id,company_id,branch_id,document_no,status,created_by,counter_id,cashier_id,
        opened_at,opening_amount,expected_amount_cache)
      VALUES(${drawer},${f.company},${f.branch},'KAS-AP2','OPEN',${f.maker.userId},${counter},${f.maker.userId},
        now(),50,50)`.execute(db);
    await expect(payments.post(f.maker, draft.id as string, randomUUID(), 1)).rejects.toMatchObject(
      { code: 'STATE_CONFLICT' },
    );
    const enough = await payments.create(f.maker, randomUUID(), {
      ...body,
      allocations: [{ supplier_invoice_id: a, amount: '30' }],
    });
    const done = await payments.post(f.maker, enough.id as string, randomUUID(), 1);
    expect(done).toMatchObject({ status: 'POSTED', drawer: { id: drawer } });
    const money = (
      await sql<{
        expected: string;
        moved: string;
      }>`SELECT expected_amount_cache::text expected,
          (SELECT sum(amount_delta) FROM cash_movements m WHERE m.cash_session_id=s.id
            AND m.movement_type='SUPPLIER_PAYMENT')::text moved
        FROM cash_sessions s WHERE id=${drawer}::uuid`.execute(db)
    ).rows[0]!;
    expect(money).toEqual({ expected: '20.00', moved: '-30.00' });
    expect(await state(a)).toEqual({ paid: '30.00', remaining: '70.00', ledger: '70.00' });
    // The drawer still closes: cash close recognises the supplier payment.
    await sql`UPDATE user_sessions SET selected_branch_id=${f.branch}::uuid,selected_warehouse_id=${f.warehouse}::uuid,
        selected_counter_id=${counter}::uuid WHERE id=${f.maker.sessionId}::uuid`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.makerRole},id,'ALLOW',${f.maker.userId} FROM permissions
      WHERE code='cash.session.close' ON CONFLICT DO NOTHING`.execute(db);
    const session = (
      await sql<{
        version_no: number;
      }>`SELECT version_no FROM cash_sessions WHERE id=${drawer}::uuid`.execute(db)
    ).rows[0]!;
    const closed = await new CashSessionCloseService(
      db,
      new AccessPolicyService(db),
      f.kernel.idempotency,
      f.kernel.audit,
      f.kernel.outbox,
      f.requests,
    ).close(f.maker, randomUUID(), drawer, {
      expected_version: session.version_no,
      counted_amount: '20.00',
    });
    expect(closed).toMatchObject({ status: 'CLOSED' });
  });
});
