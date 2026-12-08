import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { TemplateImportService } from '../../src/modules/template-import/template-import.service.js';
import { TemplateImportApprovalAdapter } from '../../src/modules/template-import/template-import.adapter.js';
import {
  parseCost,
  parseQuantity,
} from '../../src/modules/template-import/opening-stock.handler.js';

// IMP-03 (Owner 2026-12-08): opening stock from stok-awal.csv through the inventory ledger.
const HEADER = 'sku;lokasi;jumlah;harga_pokok';
const csv = (...lines: string[]) =>
  Buffer.from('﻿' + [HEADER, ...lines].join('\r\n') + '\r\n', 'utf8').toString('base64');

describe('IMP-03 quantity and cost cells', () => {
  it('reads store-style numbers and rejects the rest', () => {
    expect(parseQuantity('120')).toBe('120');
    expect(parseQuantity('1.500')).toBe('1500');
    expect(parseQuantity('1,5')).toBe('1.5');
    expect(parseQuantity('2.25')).toBe('2.25');
    expect(parseQuantity('1.500,25')).toBe('1500.25');
    for (const bad of ['-3', 'abc', '1,2,3', '1.2.3']) expect(parseQuantity(bad)).toBeNull();
    expect(parseCost('Rp 12.500')).toBe('12500');
    expect(parseCost('12500,75')).toBe('12500.75');
    expect(parseCost('12,345')).toBeNull();
  });
});

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('IMP-03 template import of opening stock PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    service: TemplateImportService,
    location: string,
    other: string;
  beforeAll(async () => {
    db = await pricingPostgres();
    f = await pricingFixture(db.database);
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
      new InventoryPostingService(f.db, f.audit, idem, f.outbox),
    );
    new TemplateImportApprovalAdapter(f.registry, service).onModuleInit();
    const maker = [
      'migration.manage',
      'migration.read',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
      'approval.request.create',
    ];
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN (${sql.join(maker)}) ON CONFLICT DO NOTHING`.execute(f.db);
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
    const branch = randomUUID(),
      warehouse = randomUUID();
    location = randomUUID();
    other = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by)
      VALUES(${branch},${f.company},'OPEN','Cabang uji','{}',${f.actor.userId})`.execute(f.db);
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by)
      VALUES(${warehouse},${f.company},${branch},'OPEN','Gudang uji','{}',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by)
      VALUES(${location},${f.company},${branch},${warehouse},'WAREHOUSE','GDG-UTAMA','Gudang Utama',true,${f.actor.userId}),
        (${other},${f.company},${branch},${warehouse},'WAREHOUSE','GDG-BELAKANG','Gudang Belakang',true,${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by)
      VALUES(${randomUUID()},${f.company},NULL,NULL,'IN_TRANSIT','JALAN','Dalam perjalanan',false,${f.actor.userId})`.execute(
      f.db,
    );
  }, 120_000);
  afterAll(async () => db?.close());

  const sku = () => String(f.sku.sku);
  const start = () =>
    service.create(f.actor, randomUUID(), {
      source_system: 'TEMPLATE',
      import_type: 'OPENING_STOCK',
    });
  async function check(id: string, version: number, content: string) {
    const up = await service.upload(f.actor, randomUUID(), id, {
      expected_version: version,
      file_name: 'stok-awal.csv',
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
  const balance = async (loc: string) =>
    (
      await sql<{
        qty: string;
        cost: string | null;
      }>`SELECT qty_balance::text qty,average_cost::text cost
        FROM stock_balances WHERE company_id=${f.company} AND sku_id=${String(f.sku.id)}::uuid
          AND stock_location_id=${loc}::uuid`.execute(f.db)
    ).rows[0];

  it('marks wrong cells and duplicates; nothing reaches the ledger', async () => {
    const b = await start();
    const result = await check(
      b.id,
      b.version_no,
      csv(
        `TIDAK-ADA;GDG-UTAMA;5;`,
        `${sku()};JALAN;5;`,
        `${sku()};Gudang Utama;0;`,
        `${sku()};GDG-BELAKANG;1,5;abc`,
        `${sku()};gdg-belakang;2;`,
      ),
    );
    expect(result.status).toBe('VALIDATED');
    expect(result.approval_request_id).toBeNull();
    const rows = (await service.preview(f.actor, b.id)).rows.map((r) => r.issues.join(' | '));
    expect(rows[0]).toMatch(/sku "TIDAK-ADA" belum ada/u);
    expect(rows[1]).toMatch(/bukan lokasi gudang/u);
    expect(rows[2]).toMatch(/lebih dari 0/u);
    expect(rows[3]).toMatch(/harga_pokok tidak valid/u);
    expect(rows[3]).toMatch(/muncul lebih dari sekali/u);
    expect(rows[4]).toMatch(/muncul lebih dari sekali/u);
    expect(await balance(location)).toBeUndefined();
  });

  it('posts opening balances with cost through the ledger, replays without a second posting, refuses a different amount', async () => {
    const b = await start();
    const checked = await check(
      b.id,
      b.version_no,
      csv(`${sku()};Gudang Utama;1.500;Rp 12.500`, `${sku()};GDG-BELAKANG;40;`),
    );
    expect(checked.status).toBe('NEEDS_REVIEW');
    const approved = await approve(b.id);
    const committed = await service.commit(f.actor, randomUUID(), b.id, approved.version_no);
    expect(committed.summary).toMatchObject({ created: 2, replayed: 0 });
    expect(await balance(location)).toEqual({ qty: '1500.0000', cost: '12500.000000' });
    expect(await balance(other)).toEqual({ qty: '40.0000', cost: null });
    const postings = await sql<{
      posting_type: string;
      external_id: string;
    }>`SELECT posting_type,external_id
      FROM inventory_postings WHERE company_id=${f.company} AND source_system='TEMPLATE' ORDER BY external_id`.execute(
      f.db,
    );
    expect(postings.rows).toEqual([
      { posting_type: 'OPENING_BALANCE', external_id: `OPENING|${sku()}@GDG-BELAKANG` },
      { posting_type: 'OPENING_BALANCE', external_id: `OPENING|${sku()}@GDG-UTAMA` },
    ]);
    const done = await service.reconcile(f.actor, randomUUID(), b.id, committed.version_no);
    expect(done.summary.reconciliation).toMatchObject({ matched: 2, result: 'MATCHED' });

    const again = await start();
    const replay = await check(
      again.id,
      again.version_no,
      csv(`${sku()};Gudang Utama;1500;Rp 12.500`, `${sku()};GDG-BELAKANG;40;`),
    );
    expect(replay.summary).toMatchObject({ error: 0, create: 0, replay: 2 });
    const ok = await approve(again.id);
    const second = await service.commit(f.actor, randomUUID(), again.id, ok.version_no);
    expect(second.summary).toMatchObject({ created: 0, replayed: 2 });
    expect(await balance(location)).toEqual({ qty: '1500.0000', cost: '12500.000000' });

    const changed = await start();
    const refused = await check(changed.id, changed.version_no, csv(`${sku()};GDG-BELAKANG;45;`));
    expect(refused.status).toBe('VALIDATED');
    const rows = (await service.preview(f.actor, changed.id)).rows;
    expect(rows[0]!.issues.join(' ')).toMatch(/jumlah lain; koreksi lewat Penyesuaian stok/u);
  });
});
