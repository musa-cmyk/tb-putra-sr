import { randomUUID } from 'node:crypto';
import type { ApiConfig } from '@tbpsr/config';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import type { Pool } from 'pg';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { SupplierPaymentService } from '../../src/modules/purchasing/supplier-payment.service.js';
import { SupplierService } from '../../src/modules/purchasing/supplier.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { CustomerMasterService } from '../../src/modules/customer-master/customer.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';

// IMP-06 (Owner 2026-12-08): suppliers from pemasok.csv and the store's old unpaid supplier invoices
// from utang-awal.csv; the existing supplier payment flow pays them.
const csv = (header: string, ...lines: string[]) =>
  Buffer.from('﻿' + [header, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');
const SUPPLIERS = 'kode_pemasok;nama;telepon;email;alamat;kota;tempo_bayar_hari';
const PAYABLES = 'kode_pemasok;no_faktur;tanggal_faktur;jatuh_tempo;sisa_utang;cabang';

const enabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
describe.skipIf(!enabled)('IMP-06 impor pemasok dan utang awal', () => {
  let db: Database, pool: Pool, f: PurchasingFixture, service: TemplateImportService;
  let payments: SupplierPaymentService, transfer: string, bank: string, branch: string;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL)
      throw new Error('Explicit migrated isolated PostgreSQL target required');
    pool = createPool(process.env.DATABASE_URL);
    db = createDatabase(pool);
    f = await purchasingFixture(pool, db);
    const access = new AccessPolicyService(db),
      idem = new IdempotencyService(),
      audit = new AuditService(),
      outbox = new OutboxService();
    // Tax numbers are not part of the template, so the encryption settings are never read here.
    const config = {} as ApiConfig;
    service = new TemplateImportService(
      db,
      access,
      audit,
      outbox,
      idem,
      f.requests,
      f.actions,
      new CustomerMasterService(db, config, access, audit, idem, outbox),
      new ProductSkuService(db, audit, idem, outbox),
      new PricingService(db, access, audit, idem, outbox),
      new InventoryPostingService(db, audit, idem, outbox),
      new SupplierService(f.kernel, config),
      f.invoices,
    );
    new TemplateImportApprovalAdapter(f.registry, service).onModuleInit();
    payments = new SupplierPaymentService(f.kernel);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.makerRole},id,'ALLOW',${f.maker.userId} FROM permissions
      WHERE code IN('migration.manage','migration.read','migration.validate','migration.commit',
        'reconciliation.run','approval.request.create','master.supplier.create')
        OR code LIKE 'payable.payment.%' ON CONFLICT DO NOTHING`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.maker.userId} FROM permissions
      WHERE code IN('migration.read','migration.approve','approval.request.read','approval.action.create')
      ON CONFLICT DO NOTHING`.execute(db);
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'migration','migration.template.approve','COMPANY',${f.company},'{}',now()-interval '1 day',${f.maker.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.maker.userId})`.execute(
      db,
    );
    transfer = randomUUID();
    bank = randomUUID();
    await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
      VALUES(${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',${f.maker.userId})`.execute(
      db,
    );
    await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
      VALUES(${bank},${f.company},'BCA','BCA Toko','•••• 0000','Toko uji',${f.maker.userId})`.execute(
      db,
    );
    branch = (
      await sql<{ code: string }>`SELECT code FROM branches WHERE id=${f.branch}::uuid`.execute(db)
    ).rows[0]!.code;
  }, 120_000);
  afterAll(async () => {
    await db?.destroy();
  });

  const start = (importType: 'SUPPLIER' | 'OPENING_PAYABLE') =>
    service.create(f.maker, randomUUID(), { source_system: 'TEMPLATE', import_type: importType });
  async function check(id: string, version: number, name: string, content: string) {
    const up = await service.upload(f.maker, randomUUID(), id, {
      expected_version: version,
      file_name: name,
      content_base64: content,
    });
    const mapped = await service.map(f.maker, randomUUID(), id, up.version_no);
    return service.validate(f.maker, randomUUID(), id, mapped.version_no);
  }
  async function approveAndCommit(id: string) {
    const b = await service.read(f.maker, id);
    const request = (
      await sql<{ version_no: number }>`SELECT version_no FROM approval_requests
        WHERE id=${b.approval_request_id}`.execute(db)
    ).rows[0]!;
    await expect(
      service.approve(f.maker, randomUUID(), id, b.version_no, request.version_no),
    ).rejects.toMatchObject({ status: 403 });
    await service.approve(f.checker, randomUUID(), id, b.version_no, request.version_no);
    const approved = await service.read(f.maker, id);
    return service.commit(f.maker, randomUUID(), id, approved.version_no);
  }
  const invoice = async (no: string) =>
    (
      await sql<{
        id: string;
        status: string;
        purchase_order_id: string | null;
        remaining: string;
        ledger: string;
        due_date: string;
      }>`SELECT id,status,purchase_order_id,remaining_amount_cache::text remaining,due_date::text,
          (SELECT sum(amount_delta)::text FROM payable_ledger l WHERE l.supplier_invoice_id=i.id) ledger
        FROM supplier_invoices i WHERE company_id=${f.company} AND supplier_invoice_no=${no}`.execute(
        db,
      )
    ).rows[0];

  it('imports suppliers; flags duplicates and look-alikes; replays add nothing', async () => {
    const bad = await start('SUPPLIER');
    const flagged = await check(
      bad.id,
      bad.version_no,
      'pemasok.csv',
      csv(
        SUPPLIERS,
        'IMP-S1;CV Satu;12;;;;30',
        'IMP-S1;CV Dua;;bukan-email;;;tiga puluh',
        'IMP-S9;F4 Supplier;;;;;',
        ';Tanpa Kode;;;;;',
      ),
    );
    expect(flagged.status).toBe('VALIDATED');
    const issues = (await service.preview(f.maker, bad.id)).rows.map((r) => r.issues.join(' | '));
    expect(issues[0]).toMatch(/berulang/u);
    expect(issues[0]).toMatch(/telepon tidak valid/u);
    expect(issues[1]).toMatch(/email tidak valid/u);
    expect(issues[1]).toMatch(/tempo_bayar_hari/u);
    expect(issues[2]).toMatch(/mirip pemasok F4/u);
    expect(issues[3]).toMatch(/kode_pemasok wajib/u);

    const b = await start('SUPPLIER');
    const ok = await check(
      b.id,
      b.version_no,
      'pemasok.csv',
      csv(
        SUPPLIERS,
        'imp-s1;CV Semen Jaya;0271 123456;;Jl. Solo 1;Surakarta;30',
        'IMP-S2;UD Besi;;;;;',
      ),
    );
    expect(ok.status).toBe('NEEDS_REVIEW');
    const committed = await approveAndCommit(b.id);
    expect(committed.summary).toMatchObject({ created: 2, replayed: 0 });
    const saved = (
      await sql<{ supplier_no: string; term: number; address: unknown }>`SELECT supplier_no,
          default_payment_term_days term,address_json address FROM suppliers
        WHERE company_id=${f.company} AND supplier_no LIKE 'IMP-%' ORDER BY supplier_no`.execute(db)
    ).rows;
    expect(saved).toEqual([
      { supplier_no: 'IMP-S1', term: 30, address: { line: 'Jl. Solo 1', city: 'Surakarta' } },
      { supplier_no: 'IMP-S2', term: 0, address: {} },
    ]);
    const done = await service.reconcile(f.maker, randomUUID(), b.id, committed.version_no);
    expect(done.summary.reconciliation).toMatchObject({ matched: 2, result: 'MATCHED' });
    const again = await start('SUPPLIER');
    const replay = await check(
      again.id,
      again.version_no,
      'pemasok.csv',
      csv(
        SUPPLIERS,
        'IMP-S1;CV Semen Jaya;0271 123456;;Jl. Solo 1;Surakarta;30',
        'IMP-S2;UD Besi;;;;;',
      ),
    );
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });
  });

  it('imports old supplier invoices as open payables; the supplier payment flow pays them', async () => {
    const bad = await start('OPENING_PAYABLE');
    await check(
      bad.id,
      bad.version_no,
      'utang-awal.csv',
      csv(
        PAYABLES,
        `TIDAK-ADA;F-1;01/11/2026;;1000;${branch}`,
        `IMP-S1;F-2;20/11/2026;01/11/2026;1000;${branch}`,
        `IMP-S1;F-3;01/11/2026;;-5;${branch}`,
        `IMP-S1;F-4;01/11/2026;;1000;${branch}`,
        `imp-s1;f-4;02/11/2026;;2000;${branch}`,
      ),
    );
    const issues = (await service.preview(f.maker, bad.id)).rows.map((r) => r.issues.join(' | '));
    expect(issues[0]).toMatch(/pemasok "TIDAK-ADA" belum ada/u);
    expect(issues[1]).toMatch(/jatuh_tempo tidak boleh sebelum/u);
    expect(issues[2]).toMatch(/sisa_utang tidak valid/u);
    expect(issues[3]).toMatch(/lebih dari sekali/u);
    expect(issues[4]).toMatch(/lebih dari sekali/u);

    const b = await start('OPENING_PAYABLE');
    const ok = await check(
      b.id,
      b.version_no,
      'utang-awal.csv',
      csv(
        PAYABLES,
        `IMP-S1;inv-778;20/11/2026;20/12/2026;4.500.000;${branch}`,
        `IMP-S2;NOTA-9;25/11/2026;;Rp 750.000;${branch}`,
      ),
    );
    expect(ok.status).toBe('NEEDS_REVIEW');
    const committed = await approveAndCommit(b.id);
    expect(committed.summary).toMatchObject({ created: 2, replayed: 0 });
    expect(await invoice('INV-778')).toMatchObject({
      status: 'POSTED',
      purchase_order_id: null,
      remaining: '4500000.00',
      ledger: '4500000.00',
      due_date: '2026-12-20',
    });
    const done = await service.reconcile(f.maker, randomUUID(), b.id, committed.version_no);
    expect(done.summary.reconciliation).toMatchObject({ matched: 2, result: 'MATCHED' });

    // The store pays part of the old invoice by bank transfer with the existing supplier payment flow.
    const supplier = (
      await sql<{
        id: string;
      }>`SELECT id FROM suppliers WHERE company_id=${f.company} AND supplier_no='IMP-S1'`.execute(
        db,
      )
    ).rows[0]!.id;
    const old = (await invoice('INV-778'))!.id;
    const open = (await payments.payables(f.maker, { supplier_id: supplier })) as {
      items: { id: string }[];
      total_remaining: string;
    };
    expect(open.items.map((i) => i.id)).toEqual([old]);
    expect(open.total_remaining).toBe('4500000.00');
    const draft = await payments.create(f.maker, randomUUID(), {
      branch_id: f.branch,
      supplier_id: supplier,
      payment_method_id: transfer,
      bank_id: bank,
      reference_no: 'TRF UTANG LAMA',
      allocations: [{ supplier_invoice_id: old, amount: '1500000' }],
    });
    await payments.post(f.maker, draft.id as string, randomUUID(), 1);
    expect(await invoice('INV-778')).toMatchObject({
      remaining: '3000000.00',
      ledger: '3000000.00',
    });

    const again = await start('OPENING_PAYABLE');
    const replay = await check(
      again.id,
      again.version_no,
      'utang-awal.csv',
      csv(
        PAYABLES,
        `IMP-S1;INV-778;20/11/2026;20/12/2026;4500000;${branch}`,
        `IMP-S2;NOTA-9;25/11/2026;;750000;${branch}`,
      ),
    );
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });

    // Without an approved import row the database refuses such an invoice.
    const row = (
      await sql<{ id: string }>`SELECT opening_import_row_id id FROM supplier_invoices
        WHERE company_id=${f.company} AND supplier_invoice_no='NOTA-9'`.execute(db)
    ).rows[0]!.id;
    await expect(
      sql`INSERT INTO supplier_invoices(id,company_id,branch_id,supplier_id,purchase_order_id,supplier_invoice_no,
          invoice_date,due_date,match_status,original_amount,match_facts_json,created_by,opening_import_row_id)
        VALUES(${randomUUID()},${f.company},${f.branch},${supplier},NULL,'PALSU',current_date,current_date,
          'MATCHED',1000,'[]',${f.maker.userId},${row})`.execute(db),
    ).rejects.toThrow();
  });
});
