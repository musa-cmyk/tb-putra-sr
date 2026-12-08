import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { NonCashPaymentService } from '../../src/modules/payments/noncash-payment.service.js';
import { PaymentConfigurationProposalService } from '../../src/modules/payments/payment-configuration-proposal.service.js';
import { CashContextConfigurationAdapter } from '../../src/modules/payments/payment-configuration.adapter.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';
import { parseDate } from '../../src/modules/template-import/opening-receivable.handler.js';

// IMP-05 (Owner 2026-12-08): the store's old unpaid invoices become opening invoices without a sales
// order, and the cashier collects them with the existing payment flow (by invoice number).
const HEADER = 'kode_pelanggan;no_nota;tanggal_nota;jatuh_tempo;sisa_piutang;cabang';
const csv = (...lines: string[]) =>
  Buffer.from('﻿' + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');

describe('IMP-05 date cells', () => {
  it('reads Indonesian and ISO dates; rejects impossible dates', () => {
    expect(parseDate('31/12/2026')).toBe('2026-12-31');
    expect(parseDate('1-2-2026')).toBe('2026-02-01');
    expect(parseDate('2026-11-05')).toBe('2026-11-05');
    for (const bad of ['31/02/2026', '2026/11/05', '12-2026', 'besok', '01/01/1999'])
      expect(parseDate(bad)).toBeNull();
  });
});

describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'IMP-05 piutang awal: nota lama dilunasi di kasir',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      service: TemplateImportService,
      noncash: NonCashPaymentService,
      customer: string,
      branch: string,
      bank: string;

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await salesConfirmFixture(pg.database, { live: true });
      const access = new AccessPolicyService(f.db),
        idem = new IdempotencyService();
      service = new TemplateImportService(
        f.db,
        access,
        f.audit,
        f.outbox,
        idem,
        f.requests,
        f.actions,
        f.customerService,
        new ProductSkuService(f.db, f.audit, idem, f.outbox),
        new PricingService(f.db, access, f.audit, idem, f.outbox),
        new InventoryPostingService(f.db, f.audit, idem, f.outbox),
      );
      new TemplateImportApprovalAdapter(f.registry, service).onModuleInit();
      const makerRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.actor.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${makerRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN('migration.manage','migration.read','migration.validate','migration.commit',
          'reconciliation.run','approval.request.create','master.payment_method.update')
        ON CONFLICT DO NOTHING`.execute(f.db);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN('migration.read','migration.approve','approval.request.read','approval.action.create')
        ON CONFLICT DO NOTHING`.execute(f.db);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN('payment.receipt.create','payment.receipt.post','payment.receipt.read')
        ON CONFLICT DO NOTHING`.execute(f.db);
      for (const [module, action] of [
        ['migration', 'migration.template.approve'],
        ['master.payment_method', 'master.payment_method.update'],
      ] as const) {
        const policy = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
          VALUES(${policy},${f.company},${module},${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})
          ON CONFLICT DO NOTHING`.execute(f.db);
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
          VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
      }
      await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
        VALUES(${randomUUID()},${f.company},NULL,'PAYMENT_RECEIPT','KW-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
        f.db,
      );
      // A bank transfer method enabled at the counter (maker-checker) and a bank.
      new CashContextConfigurationAdapter(f.registry, access).onModuleInit();
      const transfer = randomUUID();
      bank = randomUUID();
      await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,requires_reference,created_by)
        VALUES(${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',true,${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
        VALUES(${bank},${f.company},'BCA-UJI','BCA','•••• 0000','Toko uji',${f.actor.userId})`.execute(
        f.db,
      );
      const queued = (await new PaymentConfigurationProposalService(
        f.db,
        access,
        new IdempotencyService(),
        f.requests,
      ).proposeContext(f.actor, randomUUID(), transfer, {
        counter_id: f.counter,
        expected_method_version: 1,
        effective_from: new Date(Date.now() + 1500).toISOString(),
        effective_to: null,
      })) as { approval_request_id: string };
      await f.actions.record(f.checker, queued.approval_request_id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      noncash = new NonCashPaymentService(
        f.db,
        access,
        new IdempotencyService(),
        f.audit,
        f.outbox,
        new DocumentNumberService(new AuditService()),
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const saved = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Pak Nota Lama' }),
      );
      customer = (
        await sql<{
          customer_no: string;
        }>`SELECT customer_no FROM customers WHERE id=${saved.id}::uuid`.execute(f.db)
      ).rows[0]!.customer_no;
      branch = (
        await sql<{
          code: string;
        }>`SELECT b.code FROM counters c JOIN branches b ON b.id=c.branch_id
          WHERE c.id=${f.counter}::uuid`.execute(f.db)
      ).rows[0]!.code;
      await new Promise((done) => setTimeout(done, 1800));
    }, 180_000);
    afterAll(async () => {
      // The 000069 catalog test expects master.payment_method.update granted to nobody in the shared
      // disposable database; drop this file's own grant of it (the payment setup is done by then).
      if (f)
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company}
          AND permission_id=(SELECT id FROM permissions WHERE code='master.payment_method.update')`.execute(
          f.db,
        );
      await pg?.close();
    });

    const start = () =>
      service.create(f.actor, randomUUID(), {
        source_system: 'TEMPLATE',
        import_type: 'OPENING_RECEIVABLE',
      });
    async function check(id: string, version: number, content: string) {
      const up = await service.upload(f.actor, randomUUID(), id, {
        expected_version: version,
        file_name: 'piutang-awal.csv',
        content_base64: content,
      });
      const mapped = await service.map(f.actor, randomUUID(), id, up.version_no);
      return service.validate(f.actor, randomUUID(), id, mapped.version_no);
    }
    async function approve(id: string) {
      const b = await service.read(f.actor, id);
      const request = (
        await sql<{ version_no: number }>`SELECT version_no FROM approval_requests
          WHERE id=${b.approval_request_id}`.execute(f.db)
      ).rows[0]!;
      await expect(
        service.approve(f.actor, randomUUID(), id, b.version_no, request.version_no),
      ).rejects.toMatchObject({ status: 403 });
      await service.approve(f.checker, randomUUID(), id, b.version_no, request.version_no);
      return service.read(f.actor, id);
    }
    const invoice = async (no: string) =>
      (
        await sql<{
          id: string;
          sales_order_id: string | null;
          status: string;
          payment_status: string;
          remaining: string;
          ar: string;
          due_date: string;
        }>`SELECT id,sales_order_id,status,payment_status,remaining_amount_cache::text remaining,
            due_date::text,(SELECT sum(amount_delta)::text FROM receivable_ledger WHERE sales_invoice_id=i.id) ar
          FROM sales_invoices i WHERE company_id=${f.company} AND document_no=${no}`.execute(f.db)
      ).rows[0];
    const pay = async (no: string, amount: string, ref: string) => {
      const draft = await noncash.create(f.cashier, randomUUID(), {
        invoice_document_no: no,
        payment_method_code: 'TRANSFER',
        amount,
        reference_no: ref,
        bank_id: bank,
      });
      return noncash.post(f.cashier, randomUUID(), draft.id, {
        expected_version: draft.version_no,
      });
    };

    it('marks every wrong cell; nothing is written', async () => {
      const b = await start();
      const result = await check(
        b.id,
        b.version_no,
        csv(
          `TIDAK-ADA;LAMA-X1;01/11/2026;;1000;${branch}`,
          `${customer};LAMA-X2;31/02/2026;;1000;${branch}`,
          `${customer};LAMA-X3;10/11/2026;01/11/2026;1000;${branch}`,
          `${customer};LAMA-X4;01/11/2026;;0;${branch}`,
          `${customer};LAMA-X5;01/11/2099;;1000;${branch}`,
          `${customer};LAMA-X6;01/11/2026;;1000;CABANG-LAIN`,
          `${customer};LAMA-X7;01/11/2026;;1000;${branch}`,
          `${customer};lama-x7;02/11/2026;;2000;${branch}`,
        ),
      );
      expect(result.status).toBe('VALIDATED');
      expect(result.approval_request_id).toBeNull();
      const rows = (await service.preview(f.actor, b.id)).rows.map((r) => r.issues.join(' | '));
      expect(rows[0]).toMatch(/belum ada/u);
      expect(rows[1]).toMatch(/tanggal_nota tidak valid/u);
      expect(rows[2]).toMatch(/jatuh_tempo tidak boleh sebelum/u);
      expect(rows[3]).toMatch(/lebih dari 0/u);
      expect(rows[4]).toMatch(/masa depan/u);
      expect(rows[5]).toMatch(/cabang "CABANG-LAIN" belum ada/u);
      expect(rows[6]).toMatch(/lebih dari sekali/u);
      expect(rows[7]).toMatch(/lebih dari sekali/u);
      expect(await invoice('LAMA-X7')).toBeUndefined();
    });

    it('imports old invoices without an order; the cashier collects them; replays add nothing', async () => {
      const b = await start();
      const checked = await check(
        b.id,
        b.version_no,
        csv(
          `${customer};lama-001;01/11/2026;30/11/2026;150.000;${branch}`,
          `${customer};LAMA-002;05/11/2026;;Rp 50.000;${branch}`,
        ),
      );
      expect(checked.status).toBe('NEEDS_REVIEW');
      const approved = await approve(b.id);
      const committed = await service.commit(f.actor, randomUUID(), b.id, approved.version_no);
      expect(committed.summary).toMatchObject({ created: 2, replayed: 0 });
      expect(await invoice('LAMA-001')).toMatchObject({
        sales_order_id: null,
        status: 'POSTED',
        payment_status: 'UNPAID',
        remaining: '150000.00',
        ar: '150000.00',
        due_date: '2026-11-30',
      });
      expect((await invoice('LAMA-002'))?.due_date).toBe('2026-11-05');
      const done = await service.reconcile(f.actor, randomUUID(), b.id, committed.version_no);
      expect(done.summary.reconciliation).toMatchObject({ matched: 2, result: 'MATCHED' });

      // The cashier collects an old invoice by its number, in two payments, like any invoice.
      await pay('LAMA-001', '100000.00', 'TRX LAMA 01');
      expect(await invoice('LAMA-001')).toMatchObject({
        payment_status: 'PARTIAL',
        remaining: '50000.00',
        ar: '50000.00',
      });
      await pay('LAMA-001', '50000.00', 'TRX LAMA 02');
      expect(await invoice('LAMA-001')).toMatchObject({
        payment_status: 'PAID',
        remaining: '0.00',
        ar: '0.00',
      });

      // The same file again points at the same invoices (even partly paid ones); nothing is added.
      const again = await start();
      const replay = await check(
        again.id,
        again.version_no,
        csv(
          `${customer};LAMA-001;01/11/2026;30/11/2026;150000;${branch}`,
          `${customer};LAMA-002;05/11/2026;;50000;${branch}`,
        ),
      );
      expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });
      const changed = await start();
      const refused = await check(
        changed.id,
        changed.version_no,
        csv(`${customer};LAMA-002;05/11/2026;;60000;${branch}`),
      );
      expect((await service.preview(f.actor, changed.id)).rows[0]!.issues.join(' ')).toMatch(
        /pelanggan\/jumlah lain/u,
      );
      expect(refused.status).toBe('VALIDATED');
    });

    it('the database refuses an invoice without a sales order unless it is an approved import row', async () => {
      const row = (
        await sql<{
          customer_id: string;
          branch_id: string;
        }>`SELECT customer_id,branch_id FROM sales_invoices
          WHERE company_id=${f.company} AND document_no='LAMA-002'`.execute(f.db)
      ).rows[0]!;
      await expect(
        sql`INSERT INTO sales_invoices(id,company_id,branch_id,document_no,status,created_by,updated_by,posted_at,
            posted_by,sales_order_id,customer_id,invoice_date,due_date,original_amount,paid_amount_cache,
            remaining_amount_cache,payment_status)
          VALUES(${randomUUID()},${f.company},${row.branch_id},'PALSU-1','POSTED',${f.actor.userId},${f.actor.userId},
            now(),${f.actor.userId},NULL,${row.customer_id},current_date,current_date,1000,0,1000,'UNPAID')`.execute(
          f.db,
        ),
      ).rejects.toThrow();
      const staged = (
        await sql<{ id: string }>`SELECT opening_import_row_id id FROM sales_invoices
          WHERE company_id=${f.company} AND document_no='LAMA-002'`.execute(f.db)
      ).rows[0]!.id;
      await expect(
        sql`INSERT INTO sales_invoices(id,company_id,branch_id,document_no,status,created_by,updated_by,posted_at,
            posted_by,sales_order_id,opening_import_row_id,customer_id,invoice_date,due_date,original_amount,
            paid_amount_cache,remaining_amount_cache,payment_status)
          VALUES(${randomUUID()},${f.company},${row.branch_id},'PALSU-2','POSTED',${f.actor.userId},${f.actor.userId},
            now(),${f.actor.userId},NULL,${staged},${row.customer_id},current_date,current_date,1000,0,1000,'UNPAID')`.execute(
          f.db,
        ),
      ).rejects.toThrow();
    });
  },
);
