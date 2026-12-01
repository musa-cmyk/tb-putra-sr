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
import { ReceivableAgingService } from '../../src/modules/receivables/receivable-aging.service.js';

// CRD-01c (REC-01, Lock API PAY-07/PAY-08, BR-05.12): aging buckets come from the due date and
// the outstanding balance on receivable_ledger; drill-down reconciles to the customer balance;
// only full-company readers with finance.receivable.read may see it. Disposable LOCAL024 database.
type Aging = {
  as_of_date: string;
  totals: Record<string, string>;
  customers: {
    customer_id: string;
    outstanding: string;
    buckets: Record<string, string>;
    overdue_invoices: number;
    max_days_past_due: number | null;
    state: string;
    credit: { available: string } | null;
  }[];
};
type Ledger = {
  balance: string;
  open_invoices: { document_no: string; balance: string; days_past_due: number; bucket: string }[];
  entries: { entry_type: string; running_balance: string; invoice_document_no: string | null }[];
};

describe.skipIf(!process.env.LOCAL024_RUN)('CRD-01c umur piutang', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    inventory: InventoryPostingService,
    confirmer: SalesConfirmService,
    poster: SalesPostService,
    aging: ReceivableAgingService;

  const customer = async (name: string, limit: string, term: number) => {
    const c = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input({ name }));
    await sql`INSERT INTO customer_credit_profiles(id,company_id,customer_id,credit_limit,payment_term_days,
        credit_status,created_by,updated_by)
      VALUES(${randomUUID()},${f.company},${c.id}::uuid,${limit}::numeric,${term},'ACTIVE',
        ${f.actor.userId},${f.actor.userId})`.execute(f.db);
    return c;
  };
  const creditSale = async (customerId: string) => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customerId, settlement_intent: 'CREDIT' }),
      f.context,
    );
    const l = (
      await sql<{ sku_id: string; stock_location_id: string }>`SELECT sku_id,stock_location_id
        FROM sales_order_items WHERE sales_order_id=${o.id}::uuid ORDER BY line_no LIMIT 1`.execute(
        f.db,
      )
    ).rows[0]!;
    await inventory.post(f.actor, `aging-${randomUUID()}`, {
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
      { expected_version: 1 },
      f.context,
    )) as { version_no: number };
    const p = (await poster.post(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: c.version_no },
      f.context,
    )) as { invoice: { id: string; document_no: string; original_amount: string } };
    return p.invoice;
  };
  // Disposable database only: move an invoice's due date (owner may disable its own triggers).
  const dueDaysAgo = (invoiceId: string, days: number) =>
    f.db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE sales_invoices DISABLE TRIGGER USER`.execute(trx);
      await sql`UPDATE sales_invoices SET invoice_date=current_date-${days + 7}::int,
          due_date=current_date-${days}::int WHERE id=${invoiceId}::uuid`.execute(trx);
      await sql`ALTER TABLE sales_invoices ENABLE TRIGGER USER`.execute(trx);
    });
  const cents = (v: string) => Math.round(Number(v) * 100);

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
    aging = new ReceivableAgingService(f.db, f.writer.access);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
    // A dedicated finance-reader role for the full-company actor only.
    const finance = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES(${finance},${f.company},'FIN_READER','Pembaca piutang',false,${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.company},${f.actor.userId},${finance},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${finance},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='finance.receivable.read'`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
  }, 90000);
  afterAll(async () => {
    await pg?.close();
  });

  let late: string, total: number;
  it('01 bucket per hari lewat jatuh tempo; total cocok dengan buku piutang (BR-05.12)', async () => {
    const c = await customer('Kontraktor umur', '100000000', 14);
    late = c.id;
    const fresh = await creditSale(c.id);
    const mid = await creditSale(c.id);
    const old = await creditSale(c.id);
    await dueDaysAgo(mid.id, 15);
    await dueDaysAgo(old.id, 100);
    total = cents(fresh.original_amount);
    const r = (await aging.list(f.actor, { only: 'ALL' })) as Aging;
    const row = r.customers.find((x) => x.customer_id === c.id)!;
    expect(row.buckets).toMatchObject({
      current: fresh.original_amount,
      d1_30: mid.original_amount,
      d31_60: '0.00',
      d61_90: '0.00',
      d90_plus: old.original_amount,
    });
    expect(cents(row.outstanding)).toBe(3 * total);
    expect(row).toMatchObject({
      overdue_invoices: 2,
      max_days_past_due: 100,
      state: 'CREDIT_HOLD',
    });
    const sum = Object.values(row.buckets).reduce((s, v) => s + cents(v), 0);
    expect(sum).toBe(cents(row.outstanding));
    const all = Object.keys(r.totals)
      .filter((k) => k.startsWith('d') || k === 'current')
      .reduce((s, k) => s + cents(r.totals[k]!), 0);
    expect(all + cents(r.totals.credit_balance!)).toBe(cents(r.totals.outstanding!));
  });

  it('02 filter hanya telat dan pencarian nama', async () => {
    const clean = await customer('Belum jatuh tempo', '1000000', 7);
    await creditSale(clean.id); // one invoice, not yet due
    const overdue = (await aging.list(f.actor, { only: 'OVERDUE' })) as Aging;
    expect(overdue.customers.map((x) => x.customer_id)).toContain(late);
    expect(overdue.customers.map((x) => x.customer_id)).not.toContain(clean.id);
    const search = (await aging.list(f.actor, { q: 'Belum jatuh tempo' })) as Aging;
    expect(search.customers.map((x) => x.customer_id)).toEqual([clean.id]);
    expect(search.customers[0]).toMatchObject({ state: 'CURRENT', overdue_invoices: 0 });
  });

  it('03 rincian pelanggan: saldo berjalan dan faktur terbuka cocok dengan total', async () => {
    const r = (await aging.ledger(f.actor, late)) as Ledger;
    expect(cents(r.balance)).toBe(3 * total);
    expect(r.entries[0]!.running_balance).toBe(r.balance);
    expect(r.entries.every((e) => e.entry_type === 'INVOICE' && e.invoice_document_no)).toBe(true);
    expect(r.open_invoices.map((i) => i.bucket)).toEqual(['d90_plus', 'd1_30', 'current']);
    expect(r.open_invoices.map((i) => i.days_past_due)).toEqual([100, 15, 0]);
    expect(r.open_invoices.reduce((s, i) => s + cents(i.balance), 0)).toBe(3 * total);
  });

  it('04 tanpa izin atau tanpa akses seluruh perusahaan ditolak', async () => {
    await expect(aging.list(f.cashier, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(aging.ledger(f.cashier, late)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(aging.list(f.actor, { only: 'NOPE' })).rejects.toBeTruthy();
  });

  it('05 pengguna satu cabang dengan izin tetap ditolak (butuh akses seluruh perusahaan)', async () => {
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='finance.receivable.read' ON CONFLICT DO NOTHING`.execute(f.db);
    await expect(aging.list(f.cashier, {})).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(aging.ledger(f.cashier, late)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
  });
});
