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
import { CashReceiptListService } from '../../src/modules/payments/cash-receipt-list.service.js';

// PAY-NC-01b (Owner decision 2026-11-22, NC-01 "kasir langsung lunas"): the cashier records a bank
// transfer or static-QRIS payment with its reference and posts it; no drawer is touched. Same
// disposable LOCAL024 database as the SIP-A posting test.
describe.skipIf(!process.env.LOCAL024_RUN)('PAY-NC-01b pembayaran transfer dan QRIS', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    customer: { id: string },
    inventory: InventoryPostingService,
    poster: SalesPostService,
    noncash: NonCashPaymentService,
    voids: SalesVoidService,
    transfer: string,
    qris: string,
    bank: string;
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
  const invoice = async (id: string) =>
    (
      await sql<{
        payment_status: string;
        paid: string;
        remaining: string;
        ar: string;
      }>`SELECT payment_status,paid_amount_cache::text paid,remaining_amount_cache::text remaining,
          (SELECT sum(amount_delta)::text FROM receivable_ledger WHERE sales_invoice_id=i.id) ar
        FROM sales_invoices i WHERE id=${id}::uuid`.execute(f.db)
    ).rows[0]!;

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
      WHERE code IN ('sales.order.post','sales.order.void','payment.receipt.create','payment.receipt.post','payment.receipt.read')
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
    await new Promise((done) => setTimeout(done, 1800));
  }, 120000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 transfer bank: lunas, tanpa laci kas, piutang nol', async () => {
    const sale = await postedSale();
    const receipt = await pay(sale.invoice.document_no, {
      payment_method_code: 'TRANSFER',
      amount: sale.grand_total,
      reference_no: 'TRX 0001 ABC',
      bank_id: bank,
    });
    expect(receipt).toMatchObject({
      kind: 'NONCASH',
      status: 'POSTED',
      method: { code: 'TRANSFER', type: 'BANK_TRANSFER' },
      bank: { id: bank },
      reference_no: 'TRX 0001 ABC',
      permitted_actions: [],
    });
    expect(receipt.document_no).toMatch(/^KW\//u);
    expect(await invoice(sale.invoice.id)).toEqual({
      payment_status: 'PAID',
      paid: sale.grand_total,
      remaining: '0.00',
      ar: '0.00',
    });
    const cash = await sql<{ n: number }>`SELECT count(*)::int n FROM cash_movements
      WHERE reference_id=${receipt.id}::uuid`.execute(f.db);
    expect(cash.rows[0]!.n).toBe(0);
  });

  it('02 QRIS sebagian; referensi yang sama ditolak; sisanya dengan referensi lain', async () => {
    const sale = await postedSale();
    const half = (Number(sale.grand_total) / 2).toFixed(2);
    await pay(sale.invoice.document_no, {
      payment_method_code: 'QRIS',
      amount: half,
      reference_no: 'QR-777',
    });
    expect((await invoice(sale.invoice.id)).payment_status).toBe('PARTIAL');
    await expect(
      pay(sale.invoice.document_no, {
        payment_method_code: 'qris',
        amount: half,
        reference_no: ' qr-777 ',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [expect.objectContaining({ code: 'REFERENCE_ALREADY_USED' })],
    });
    const rest = (Number(sale.grand_total) - Number(half)).toFixed(2);
    await pay(sale.invoice.document_no, {
      payment_method_code: 'QRIS',
      amount: rest,
      reference_no: 'QR-778',
    });
    expect(await invoice(sale.invoice.id)).toMatchObject({ payment_status: 'PAID', ar: '0.00' });
  });

  it('03 tidak boleh melebihi sisa tagihan; rekening wajib untuk transfer, dilarang untuk QRIS', async () => {
    const sale = await postedSale();
    const over = (Number(sale.grand_total) + 1).toFixed(2);
    for (const [body, code] of [
      [
        { payment_method_code: 'QRIS', amount: over, reference_no: 'QR-OVER' },
        'INVOICE_OVERALLOCATED',
      ],
      [{ payment_method_code: 'TRANSFER', amount: '1.00', reference_no: 'TRX-NOBANK' }, 'REQUIRED'],
      [
        { payment_method_code: 'QRIS', amount: '1.00', reference_no: 'QR-BANK', bank_id: bank },
        'NOT_ALLOWED',
      ],
    ] as const)
      await expect(
        noncash.create(f.cashier, randomUUID(), {
          invoice_document_no: sale.invoice.document_no,
          ...body,
        }),
      ).rejects.toMatchObject({ fieldErrors: [expect.objectContaining({ code })] });
  });

  it('04 metode yang belum diaktifkan di loket ditolak', async () => {
    const sale = await postedSale();
    await expect(
      noncash.create(f.cashier, randomUUID(), {
        invoice_document_no: sale.invoice.document_no,
        payment_method_code: 'QRIS-LAIN',
        amount: '1.00',
        reference_no: 'QR-LAIN-1',
      }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });

  it('05 mengulang kunci yang sama tidak membuat struk kedua', async () => {
    const sale = await postedSale();
    const key = randomUUID();
    const body = {
      invoice_document_no: sale.invoice.document_no,
      payment_method_code: 'QRIS',
      amount: '1.00',
      reference_no: 'QR-IDEM',
    };
    const first = await noncash.create(f.cashier, key, body);
    const again = await noncash.create(f.cashier, key, body);
    expect(again.id).toBe(first.id);
  });

  it('06 penjualan yang dibayar non-tunai belum bisa dibatalkan di kasir', async () => {
    const sale = await postedSale();
    await pay(sale.invoice.document_no, {
      payment_method_code: 'QRIS',
      amount: sale.grand_total,
      reference_no: 'QR-VOID',
    });
    const context = (await voids.context(f.cashier, sale.id, f.context)) as {
      blockers: string[];
    };
    expect(context.blockers).toContain('NON_CASH_PAYMENT');
  });

  it('08 daftar pembayaran memuat struk transfer/QRIS beserta jenisnya (PAY-LIST-02)', async () => {
    const access = new AccessPolicyService(f.db);
    const list = new CashReceiptListService(
      f.db,
      access,
      new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
    );
    const sale = await postedSale();
    const receipt = await pay(sale.invoice.document_no, {
      payment_method_code: 'TRANSFER',
      amount: sale.grand_total,
      reference_no: 'LIST-0008',
      bank_id: bank,
    });
    const actor = {
      companyId: f.cashier.companyId,
      userId: f.cashier.userId,
      sessionId: f.cashier.sessionId,
      securityEpoch: f.cashier.securityEpoch,
      requestId: randomUUID(),
    };
    const page = await list.list(actor, { document_no: receipt.document_no });
    expect(page.coverage).toBe('INVOICE_RECEIPT_SLICE');
    expect(page.items).toEqual([
      expect.objectContaining({
        id: receipt.id,
        payment_kind: 'NONCASH',
        method_code: 'TRANSFER',
        invoice_document_no: sale.invoice.document_no,
        counter_id: f.counter,
        status: 'POSTED',
        total_amount: sale.grand_total,
      }),
    ]);
    const byMethod = await list.list(actor, { method_code: 'TRANSFER' });
    expect(byMethod.items.every((r) => r.method_code === 'TRANSFER')).toBe(true);
    expect(byMethod.items.map((r) => r.id)).toContain(receipt.id);
  });

  it('07 database menolak jalan pintas: posting tanpa saksi atau saksi yang tidak cocok', async () => {
    const sale = await postedSale();
    const draft = await noncash.create(f.cashier, randomUUID(), {
      invoice_document_no: sale.invoice.document_no,
      payment_method_code: 'QRIS',
      amount: '1.00',
      reference_no: 'QR-FORGE',
    });
    await expect(
      f.db.transaction().execute(async (trx) => {
        await sql`UPDATE payment_receipts SET status='POSTED',posted_at=now(),posted_by=${f.cashier.userId},
          unallocated_amount_cache=0 WHERE id=${draft.id}::uuid`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.db.transaction().execute(async (trx) => {
        await sql`INSERT INTO payment_noncash_postings(id,company_id,payment_receipt_id,payment_method_id,reference_key,posted_at,posted_by)
          VALUES(${randomUUID()},${f.company},${draft.id}::uuid,${qris},'QR-FORGE',now(),${f.cashier.userId})`.execute(
          trx,
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
