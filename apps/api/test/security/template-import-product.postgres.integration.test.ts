import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';
import { parseMoney } from '../../src/modules/template-import/product.handler.js';

// IMP-02 (Owner 2026-12-08): products, SKUs and selling prices from barang.csv. One Pemeriksa
// approval for the file and one action for all its prices; every price keeps its own F0-B evidence.
const HEADER =
  'kode_barang;nama_barang;kategori;merek;alias;bisa_diretur;sku;satuan;harga_jual;harga_minimum;daftar_harga;stok_minimum';
const csv = (...lines: string[]) =>
  Buffer.from('﻿' + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');

describe('IMP-02 money cells', () => {
  it('reads the ways a store writes rupiah, and nothing else', () => {
    expect(parseMoney('65000')).toBe('65000.00');
    expect(parseMoney('65.000')).toBe('65000.00');
    expect(parseMoney('Rp 1.250.000,5')).toBe('1250000.50');
    expect(parseMoney('12500.75')).toBe('12500.75');
    expect(parseMoney('0')).toBe('0.00');
    for (const bad of ['abc', '65,000.00', '-5', '1.2.3', '65.0000'])
      expect(parseMoney(bad)).toBeNull();
  });
});

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('IMP-02 template import of legacy products PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: TemplateImportService,
    list: string;
  beforeAll(async () => {
    db = await pricingPostgres();
    f = await pricingFixture(db.database);
    await f.policy();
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
      f.service,
    );
    new TemplateImportApprovalAdapter(f.registry, service).onModuleInit();
    const maker = [
      'migration.manage',
      'migration.read',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
    ];
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN (${sql.join([...maker, 'approval.request.create'])}) ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN('migration.read','migration.approve') ON CONFLICT DO NOTHING`.execute(f.db);
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'migration','migration.template.approve','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    const priceList = await f.service.save(
      f.actor,
      randomUUID(),
      f.listInput({ code: 'UMUM', effective_from: new Date(Date.now() - 86400000).toISOString() }),
    );
    list = String(priceList.code);
  }, 120_000);
  afterAll(async () => db?.close());

  const start = () =>
    service.create(f.actor, randomUUID(), { source_system: 'TEMPLATE', import_type: 'PRODUCT' });
  async function check(id: string, version: number, content: string) {
    const up = await service.upload(f.actor, randomUUID(), id, {
      expected_version: version,
      file_name: 'barang.csv',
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
    await service.approve(f.checker, randomUUID(), id, b.version_no, request.version_no);
    return service.read(f.actor, id);
  }
  const good = () =>
    csv(
      `SMN;Semen Gresik;PRICE;;Semen;ya;SMN-50;PCS;65.000;;${list};1.000`,
      `SMN;Semen Gresik;PRICE;;Semen;ya;SMN-40;Pricing test pieces;52000;50000;${list};2,5`,
      `PKU;Paku 5 cm;PRICE;;;tidak;PKU-5;PCS;;;;`,
    );

  it('marks every wrong cell and never stages a request for a file with errors', async () => {
    const b = await start();
    const result = await check(
      b.id,
      b.version_no,
      csv(
        `PSR;Pasir;TIDAKADA;;;mungkin;PSR-1;PCS;abc;;${list};banyak`,
        `PSR;Pasir Lain;PRICE;;;;PSR-2;KG;1000;2000;;`,
        `${String(f.product.code)};Kode bentrok;PRICE;;;;BARU-1;PCS;;;;`,
      ),
    );
    expect(result.status).toBe('VALIDATED');
    expect(result.approval_request_id).toBeNull();
    const rows = (await service.preview(f.actor, b.id)).rows.map((r) => r.issues.join(' | '));
    expect(rows[0]).toMatch(/kategori "TIDAKADA" belum ada/u);
    expect(rows[0]).toMatch(/bisa_diretur/u);
    expect(rows[0]).toMatch(/harga_jual tidak valid/u);
    expect(rows[0]).toMatch(/stok_minimum tidak valid/u);
    expect(rows[1]).toMatch(/satuan "KG" belum ada/u);
    expect(rows[1]).toMatch(/harga_minimum lebih besar/u);
    expect(rows[1]).toMatch(/daftar_harga wajib/u);
    expect(rows[1]).toMatch(/berbeda dengan baris lain/u);
    expect(rows[2]).toMatch(/kode_barang sudah dipakai/u);
  });

  it('imports products, SKUs and draft prices; the Pemeriksa activates all prices at once; replays add nothing', async () => {
    const b = await start();
    const checked = await check(b.id, b.version_no, good());
    expect(checked.status).toBe('NEEDS_REVIEW');
    expect(checked.summary).toMatchObject({ total: 3, error: 0, create: 3 });
    const approved = await approve(b.id);
    const committed = await service.commit(f.actor, randomUUID(), b.id, approved.version_no);
    expect(committed.status).toBe('COMMITTED');
    const skus = (
      await sql<{
        sku: string;
        code: string;
        returnable: boolean;
        min: string;
      }>`SELECT s.sku,p.code,p.returnable,s.min_stock_default::text min
        FROM product_skus s JOIN products p ON p.id=s.product_id
        WHERE s.company_id=${f.company} AND s.sku IN('SMN-50','SMN-40','PKU-5') ORDER BY s.sku`.execute(
        f.db,
      )
    ).rows;
    expect(skus).toEqual([
      { sku: 'PKU-5', code: 'PKU', returnable: false, min: '0.0000' },
      { sku: 'SMN-40', code: 'SMN', returnable: true, min: '2.5000' },
      { sku: 'SMN-50', code: 'SMN', returnable: true, min: '1000.0000' },
    ]);
    const prices = async () =>
      (
        await sql<{
          sku: string;
          selling_price: string;
          minimum_price: string;
          active: boolean;
        }>`SELECT s.sku,
            i.selling_price::text,i.minimum_price::text,i.active FROM price_list_items i
          JOIN product_skus s ON s.id=i.sku_id WHERE i.company_id=${f.company} AND s.sku LIKE 'SMN-%'
          ORDER BY s.sku`.execute(f.db)
      ).rows;
    expect(await prices()).toEqual([
      { sku: 'SMN-40', selling_price: '52000.00', minimum_price: '50000.00', active: false },
      { sku: 'SMN-50', selling_price: '65000.00', minimum_price: '65000.00', active: false },
    ]);
    expect((await service.preview(f.actor, b.id)).prices).toEqual({
      total: 2,
      pending: 2,
      approved: 0,
    });
    // The uploader cannot approve the prices; the Pemeriksa approves both in one action.
    await expect(service.approvePrices(f.actor, randomUUID(), b.id)).rejects.toMatchObject({
      status: 403,
    });
    const key = randomUUID();
    expect(await service.approvePrices(f.checker, key, b.id)).toMatchObject({
      total: 2,
      pending: 0,
      approved: 2,
      failed: 0,
    });
    expect(await service.approvePrices(f.checker, key, b.id)).toMatchObject({
      approved: 2,
      failed: 0,
    });
    expect((await prices()).every((p) => p.active)).toBe(true);
    const done = await service.reconcile(f.actor, randomUUID(), b.id, committed.version_no);
    expect(done.summary.reconciliation).toMatchObject({
      source_rows: 3,
      matched: 3,
      result: 'MATCHED',
    });

    const again = await start();
    const replay = await check(again.id, again.version_no, good());
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 3 });
    const ok = await approve(again.id);
    const second = await service.commit(f.actor, randomUUID(), again.id, ok.version_no);
    expect(second.summary).toMatchObject({ created: 0, replayed: 3 });
    expect(await prices()).toHaveLength(2);
    expect((await service.preview(f.actor, again.id)).prices).toEqual({
      total: 0,
      pending: 0,
      approved: 0,
    });
  });
});
