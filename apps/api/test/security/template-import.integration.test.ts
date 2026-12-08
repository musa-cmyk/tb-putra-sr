import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerFixture, type CustomerFixture } from '../helpers/customer.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { PricingService } from '../../src/modules/pricing/pricing.service.js';
import { parseCsv } from '../../src/modules/template-import/csv.js';
import { TEMPLATES, templateCsv } from '../../src/modules/template-import/templates.js';

// IMP-01: legacy customers from the store's CSV template, through staging, F0-B review and the
// customer domain service; replays never make a second customer.
const HEADER =
  'kode_pelanggan;nama;jenis_pelanggan;alias;telepon;email;alamat;kota;provinsi;kode_pos';
const csv = (...lines: string[]) =>
  Buffer.from('\uFEFF' + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');

describe('IMP-01 template import of legacy customers', () => {
  let f: CustomerFixture, close: () => Promise<void>, service: TemplateImportService;
  const checker = () => f.noPermission;
  beforeAll(async () => {
    const test = await createTestDatabase();
    close = test.close;
    f = await customerFixture(test.database);
    const db = f.db,
      access = new AccessPolicyService(db),
      idem = new IdempotencyService(),
      registry = new ApprovalSubjectAdapterRegistry();
    const requests = new ApprovalRequestService(db, registry, access, idem, f.audit, f.outbox);
    const actions = new ApprovalActionService(db, registry, access, idem, f.audit, f.outbox);
    service = new TemplateImportService(
      db,
      access,
      f.audit,
      f.outbox,
      idem,
      requests,
      actions,
      f.service,
      new ProductSkuService(db, f.audit, idem, f.outbox),
      new PricingService(db, access, f.audit, idem, f.outbox),
    );
    new TemplateImportApprovalAdapter(registry, service).onModuleInit();
    const maker = [
      'migration.manage',
      'migration.read',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
      'approval.request.create',
      'approval.request.read',
    ];
    for (const code of [...maker, 'migration.approve', 'approval.action.create'])
      await sql`INSERT INTO permissions(id,code,module,action,description,sensitive)
        VALUES(${randomUUID()},${code},${code.split('.')[0]},${code.split('.').at(-1)},'test',true)
        ON CONFLICT(code) DO NOTHING`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN (${sql.join(maker)}) ON CONFLICT DO NOTHING`.execute(db);
    const checkerRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES(${checkerRole},${f.company},'IMP_CHECKER','Pemeriksa',false,${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${f.company},${checker().userId},${checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN('migration.read','migration.approve','approval.request.read','approval.action.create')`.execute(
      db,
    );
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'migration','migration.template.approve','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${checkerRole},1,false,${f.actor.userId})`.execute(
      db,
    );
  }, 120_000);
  afterAll(async () => close?.());

  const start = () =>
    service.create(f.actor, randomUUID(), { source_system: 'TEMPLATE', import_type: 'CUSTOMER' });
  async function check(id: string, version: number, content: string) {
    const up = await service.upload(f.actor, randomUUID(), id, {
      expected_version: version,
      file_name: 'pelanggan.csv',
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
    await service.approve(checker(), randomUUID(), id, b.version_no, request.version_no);
    return service.read(f.actor, id);
  }

  it('template download parses back to its own columns', () => {
    const t = TEMPLATES.CUSTOMER!;
    const parsed = parseCsv(templateCsv(t).replace(/^\uFEFF/u, ''));
    expect(parsed.header).toEqual(t.columns.map((c) => c.name));
    expect(parsed.rows).toHaveLength(1);
  });

  it('refuses users without the import permission and files missing template columns', async () => {
    await expect(
      service.create(f.noPermission, randomUUID(), {
        source_system: 'TEMPLATE',
        import_type: 'CUSTOMER',
      }),
    ).rejects.toMatchObject({ status: 403 });
    const b = await start();
    await expect(
      service.upload(f.actor, randomUUID(), b.id, {
        expected_version: b.version_no,
        file_name: 'pelanggan.csv',
        content_base64: Buffer.from('kode_pelanggan;nama\nA;B\n').toString('base64'),
      }),
    ).rejects.toMatchObject({ status: 422, fieldErrors: [{ code: 'MISSING_COLUMNS' }] });
    expect(
      (await sql`SELECT 1 FROM migration_files WHERE migration_batch_id=${b.id}`.execute(f.db))
        .rows,
    ).toHaveLength(0);
  });

  it('stages, flags errors without asking review, then imports through the Pemeriksa and replays', async () => {
    const type = f.type as { code: string };
    const before = await start();
    const bad = await check(
      before.id,
      before.version_no,
      csv(
        `LAMA-001;Toko Sumber Rejeki;${type.code};;0812 1111 2222;;Jl. Merdeka 1;Boyolali;Jawa Tengah;57378`,
        `LAMA-002;Pak Darto;GROSIR-X;;;;;;;`,
        `LAMA-001;Bu Sri;${type.code};;;;;;;`,
      ),
    );
    expect(bad.status).toBe('VALIDATED');
    // Both copies of a repeated code are flagged: the store decides which one is right.
    expect(bad.summary).toMatchObject({ total: 3, error: 3 });
    expect(bad.approval_request_id).toBeNull();
    const rows = (await service.preview(f.actor, before.id)).rows;
    expect(rows[1]!.issues.join(' ')).toMatch(/GROSIR-X/u);
    expect(rows[2]!.issues.join(' ')).toMatch(/berulang/u);
    expect(
      (await sql`SELECT 1 FROM customers WHERE customer_no LIKE 'LAMA-%'`.execute(f.db)).rows,
    ).toHaveLength(0);

    const fixed = await check(
      before.id,
      bad.version_no,
      csv(
        `LAMA-001;Toko Sumber Rejeki;${type.code};Sumber;0812 1111 2222;;Jl. Merdeka 1;Boyolali;Jawa Tengah;57378`,
        `LAMA-002;Pak Darto;${type.code.toLowerCase()};;;darto@contoh.id;;;;`,
      ),
    );
    expect(fixed.status).toBe('NEEDS_REVIEW');
    expect(fixed.summary).toMatchObject({ total: 2, error: 0, create: 2, replay: 0 });
    const approved = await approve(before.id);
    expect(approved.status).toBe('APPROVED');
    const key = randomUUID();
    const committed = await service.commit(f.actor, key, before.id, approved.version_no);
    expect(committed.status).toBe('COMMITTED');
    expect(await service.commit(f.actor, key, before.id, approved.version_no)).toEqual(committed);
    const made = (
      await sql<{
        id: string;
        customer_no: string;
        alias: string | null;
      }>`SELECT id,customer_no,alias
        FROM customers WHERE company_id=${f.company} AND customer_no LIKE 'LAMA-%' ORDER BY customer_no`.execute(
        f.db,
      )
    ).rows;
    expect(made.map((c) => c.customer_no)).toEqual(['LAMA-001', 'LAMA-002']);
    const address = (
      await sql<{
        city: string;
        is_default: boolean;
      }>`SELECT city,is_default FROM customer_addresses
        WHERE customer_id=${made[0]!.id}`.execute(f.db)
    ).rows;
    expect(address).toEqual([{ city: 'Boyolali', is_default: true }]);
    const done = await service.reconcile(f.actor, randomUUID(), before.id, committed.version_no);
    expect(done.status).toBe('RECONCILED');
    expect(done.summary.reconciliation).toMatchObject({
      source_rows: 2,
      matched: 2,
      result: 'MATCHED',
    });

    // The same file again: both rows point at the customers already imported, none are added.
    const again = await start();
    const replay = await check(
      again.id,
      again.version_no,
      csv(
        `LAMA-001;Toko Sumber Rejeki;${type.code};Sumber;0812 1111 2222;;Jl. Merdeka 1;Boyolali;Jawa Tengah;57378`,
        `LAMA-002;Pak Darto;${type.code};;;darto@contoh.id;;;;`,
      ),
    );
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });
    const ok = await approve(again.id);
    const second = await service.commit(f.actor, randomUUID(), again.id, ok.version_no);
    expect(second.summary).toMatchObject({ created: 0, replayed: 2 });
    expect(
      (await sql`SELECT 1 FROM customers WHERE customer_no LIKE 'LAMA-%'`.execute(f.db)).rows,
    ).toHaveLength(2);
  });

  it('flags a row that looks like an existing customer instead of merging', async () => {
    await f.service.saveCustomer(f.actor, randomUUID(), {
      customer_no: 'APP-77',
      customer_type_id: (f.type as { id: string }).id,
      name: 'CV Maju Jaya',
      phone: '0813 5555 6666',
    });
    const b = await start();
    const result = await check(
      b.id,
      b.version_no,
      csv(`LAMA-900;Toko Lain;${(f.type as { code: string }).code};;0813-5555-6666;;;;;`),
    );
    expect(result.summary).toMatchObject({ error: 1 });
    const rows = (await service.preview(f.actor, b.id)).rows;
    expect(rows[0]!.issues.join(' ')).toMatch(/APP-77/u);
  });
});
