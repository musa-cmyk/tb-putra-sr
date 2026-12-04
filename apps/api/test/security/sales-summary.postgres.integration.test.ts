import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { NonCashPaymentService } from '../../src/modules/payments/noncash-payment.service.js';
import {
  CashContextConfigurationAdapter,
  ReceiptSequenceConfigurationAdapter,
} from '../../src/modules/payments/payment-configuration.adapter.js';
import { PaymentConfigurationProposalService } from '../../src/modules/payments/payment-configuration-proposal.service.js';
import { SalesVoidService } from '../../src/modules/sales/sales-void.service.js';
import { SalesVoidAdapter } from '../../src/modules/sales/sales-void.adapter.js';
import { SalesSummaryService } from '../../src/modules/sales-report/sales-summary.service.js';

// RPT-SALES-01 (PRD-RPT-001/002, BR-12.01/02/03/05/07): the sales summary counts posted invoices
// by posting day, keeps voided invoices out of booked sales, totals payments per method, and
// follows the user's branch scope. Same disposable LOCAL024 database as PAY-NC-01b.
describe.skipIf(!process.env.LOCAL024_RUN)('RPT-SALES-01 ringkasan penjualan', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    customer: { id: string },
    inventory: InventoryPostingService,
    poster: SalesPostService,
    noncash: NonCashPaymentService,
    voids: SalesVoidService,
    transfer: string,
    qris: string,
    bank: string,
    report: SalesSummaryService,
    reason: string,
    otherBranch: string;
  const soon = () => new Date(Date.now() + 1500).toISOString();

  const postedSale = async () => {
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
    await inventory.post(f.actor, `nc-${randomUUID()}`, {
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
    return (await poster.post(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: c.version_no },
      f.context,
    )) as {
      id: string;
      version_no: number;
      grand_total: string;
      invoice: { id: string; document_no: string };
    };
  };
  const pay = async (invoiceNo: string, body: Record<string, unknown>, key = randomUUID()) => {
    const draft = await noncash.create(f.cashier, key, {
      invoice_document_no: invoiceNo,
      ...body,
    });
    return noncash.post(f.cashier, randomUUID(), draft.id, { expected_version: draft.version_no });
  };
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    customer = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Pelanggan transfer' }),
    );
    const access = new AccessPolicyService(f.db);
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
    noncash = new NonCashPaymentService(
      f.db,
      access,
      new IdempotencyService(),
      f.audit,
      f.outbox,
      new DocumentNumberService(new AuditService()),
      new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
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
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('sales.order.post','sales.order.void','payment.receipt.create','payment.receipt.post','payment.receipt.read','sales.order.read')
      ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    // Store setup through the real maker-checker path: receipt numbering and counter contexts.
    const makerRole = (
      await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
        AND user_id=${f.actor.userId} LIMIT 1`.execute(f.db)
    ).rows[0]!.role_id;
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${makerRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('master.payment_method.update','admin.document_sequence.create') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    for (const [module, action] of [
      ['master.payment_method', 'master.payment_method.update'],
      ['admin.document_sequence', 'admin.document_sequence.create'],
    ] as const) {
      const policy = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
        VALUES(${policy},${f.company},${module},${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
        VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        f.db,
      );
    }
    new CashContextConfigurationAdapter(f.registry, access).onModuleInit();
    new ReceiptSequenceConfigurationAdapter(f.registry, access).onModuleInit();
    const proposals = new PaymentConfigurationProposalService(
      f.db,
      access,
      new IdempotencyService(),
      f.requests,
    );
    const approve = (request: string) =>
      f.actions.record(f.checker, request, randomUUID(), { action: 'APPROVE', expectedVersion: 1 });
    const sequence = (await proposals.proposeSequence(f.actor, randomUUID(), {
      branch_id: f.branch,
      prefix_template: 'KW/{BR}/{PERIOD}/{SEQ:4}',
      period_pattern: 'YYYYMM',
      effective_from: soon(),
      effective_to: null,
    })) as { approval_request_id: string };
    await approve(sequence.approval_request_id);
    transfer = randomUUID();
    qris = randomUUID();
    bank = randomUUID();
    await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,requires_reference,created_by)
      VALUES(${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',true,${f.actor.userId}),
            (${qris},${f.company},'QRIS','QRIS statis','QRIS',true,${f.actor.userId}),
            (${randomUUID()},${f.company},'QRIS-LAIN','QRIS lain','QRIS',true,${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
      VALUES(${bank},${f.company},'BCA-UJI','BCA','•••• 0000','Toko uji',${f.actor.userId})`.execute(
      f.db,
    );
    for (const method of [transfer, qris]) {
      const queued = (await proposals.proposeContext(f.actor, randomUUID(), method, {
        counter_id: f.counter,
        expected_method_version: 1,
        effective_from: soon(),
        effective_to: null,
      })) as { approval_request_id: string };
      await approve(queued.approval_request_id);
    }
    report = new SalesSummaryService(f.db, access);
    new SalesVoidAdapter(f.registry, voids).onModuleInit();
    reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${reason},${f.company},'sales.void','SALAH_INPUT','Salah input transaksi',${f.actor.userId})`.execute(
      f.db,
    );
    const voidPolicy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${voidPolicy},${f.company},'sales','sales.order.void','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${voidPolicy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    otherBranch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by,updated_by)
      VALUES(${otherBranch},${f.company},'LAIN','Cabang lain','{}'::jsonb,${f.actor.userId},${f.actor.userId})`.execute(
      f.db,
    );
    // The full-company actor reads reports through a dedicated role (its other role is shared
    // with the cashier); the cashier (one branch) gets report.read only in test 03.
    const readerRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES(${readerRole},${f.company},'RPT_READER','Pembaca laporan',false,${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.company},${f.actor.userId},${readerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${readerRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('report.read','sales.order.read','payment.receipt.read')`.execute(f.db);
    await new Promise((done) => setTimeout(done, 1800));
  }, 120000);
  afterAll(async () => {
    await pg?.close();
  });

  type Summary = {
    period: { from: string; to: string; days: number };
    scope: { branches: { id: string }[] };
    totals: Record<string, string | number | null>;
    days: { date: string; invoices: number; booked_sales: string; collected: string | null }[];
    payments_by_method: { code: string; amount: string; receipts: number }[] | null;
    branches: { branch_id: string; invoices: number; booked_sales: string }[];
    top_products: { sku: string; qty_base: string; amount: string }[];
    metric_version: string;
    profit: Record<string, unknown> | null;
  };
  const cents = (v: unknown) => Math.round(Number(v) * 100);
  let paid: Awaited<ReturnType<typeof postedSale>>, open: Awaited<ReturnType<typeof postedSale>>;

  it('01 penjualan terposting dihitung; yang dibatalkan dipisah; uang masuk per metode', async () => {
    const before = (await report.summary(f.actor, {})) as Summary;
    paid = await postedSale();
    open = await postedSale();
    const voided = await postedSale();
    await pay(paid.invoice.document_no, {
      payment_method_code: 'TRANSFER',
      amount: paid.grand_total,
      reference_no: 'RPT-0001',
      bank_id: bank,
    });
    const v = (await voids.request(
      f.cashier,
      randomUUID(),
      voided.id,
      { expected_version: voided.version_no, reason_code_id: reason },
      f.context,
    )) as { approval: { id: string } };
    await f.actions.record(f.checker, v.approval.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const r = (await report.summary(f.actor, {})) as Summary;
    expect(r.period.days).toBe(1);
    expect(r.metric_version).toBe('SALES-SUMMARY-2');
    expect(Number(r.totals.invoices) - Number(before.totals.invoices)).toBe(2);
    expect(cents(r.totals.booked_sales) - cents(before.totals.booked_sales)).toBe(
      cents(paid.grand_total) + cents(open.grand_total),
    );
    expect(Number(r.totals.voided_invoices) - Number(before.totals.voided_invoices)).toBe(1);
    expect(cents(r.totals.voided_amount) - cents(before.totals.voided_amount)).toBe(
      cents(voided.grand_total),
    );
    expect(cents(r.totals.collected) - cents(before.totals.collected)).toBe(
      cents(paid.grand_total),
    );
    expect(r.payments_by_method?.find((m) => m.code === 'TRANSFER')).toMatchObject({
      amount: paid.grand_total,
      receipts: 1,
    });
    // One day row; branch rows and day rows reconcile to the totals.
    expect(r.days).toHaveLength(1);
    expect(r.days[0]!.booked_sales).toBe(r.totals.booked_sales);
    expect(r.branches.reduce((s, b) => s + cents(b.booked_sales), 0)).toBe(
      cents(r.totals.booked_sales),
    );
    expect(r.branches.find((b) => b.branch_id === otherBranch)).toMatchObject({ invoices: 0 });
    expect(r.top_products.length).toBeGreaterThan(0);
    expect(Number(r.top_products[0]!.qty_base)).toBeGreaterThan(0);
  });

  it('02 filter tanggal: hari tanpa penjualan bernilai nol; rentang salah ditolak', async () => {
    const empty = (await report.summary(f.actor, {
      from: '2020-01-01',
      to: '2020-01-31',
    })) as Summary;
    expect(empty.period.days).toBe(31);
    expect(empty.totals).toMatchObject({ invoices: 0, booked_sales: '0.00', collected: '0.00' });
    expect(empty.days).toEqual([]);
    for (const q of [
      { from: '2020-02-02', to: '2020-02-01' },
      { from: '2020-01-01', to: '2020-02-01' },
      { from: '2026-02-30' },
      { from: 'kemarin' },
    ])
      await expect(report.summary(f.actor, q)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('03 cakupan cabang: kasir satu cabang hanya melihat cabangnya; tanpa izin ditolak', async () => {
    await expect(report.summary(f.cashier, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code='report.read' ON CONFLICT DO NOTHING`.execute(f.db);
    const mine = (await report.summary(f.cashier, {})) as Summary;
    expect(mine.scope.branches.map((b) => b.id)).toEqual([f.branch]);
    await expect(report.summary(f.cashier, { branch_id: otherBranch })).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    const other = (await report.summary(f.actor, { branch_id: otherBranch })) as Summary;
    expect(other.totals).toMatchObject({ invoices: 0, booked_sales: '0.00' });
  });

  it('04 tanpa izin baca pembayaran: bagian uang masuk tidak ditampilkan', async () => {
    await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.cashierRole}
      AND permission_id=(SELECT id FROM permissions WHERE code='payment.receipt.read')`.execute(
      f.db,
    );
    const r = (await report.summary(f.cashier, {})) as Summary;
    expect(r.totals.collected).toBeNull();
    expect(r.payments_by_method).toBeNull();
    expect(r.days.every((d) => d.collected === null)).toBe(true);
  });
});
