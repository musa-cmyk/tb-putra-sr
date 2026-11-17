import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { StockLocationService } from '../../src/modules/stock-locations/stock-location.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { customerFixture } from '../helpers/customer.fixture.js';
import { pricingPostgres } from '../helpers/pricing.fixture.js';

// LOC-01 (Owner decision 2026-11-17, DEMO-B5): warehouse stock locations through the locked
// `stock-locations` master pattern: scope, permission, idempotency, OCC, audit/outbox, and
// deactivation blocked while the location is still in use.
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')('LOC-01 stock locations', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>;
  let service: StockLocationService;
  let f: Awaited<ReturnType<typeof customerFixture>>;
  const branch = { pst: randomUUID(), smu: randomUUID() };
  const warehouse = { pst: randomUUID(), smu: randomUUID(), closed: randomUUID() };
  let owner: ActorContext, smuOnly: ActorContext, noPermission: ActorContext;
  let sku: string;

  beforeAll(async () => {
    pg = await pricingPostgres();
    const db = pg.database;
    f = await customerFixture(db);
    owner = f.actor;
    noPermission = f.noPermission;
    smuOnly = f.branchOnly;
    for (const [code, id] of Object.entries(branch))
      await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by)
          VALUES(${id},${f.company},${code.toUpperCase()},${`Cabang ${code}`},'{}',${owner.userId})`.execute(
        db,
      );
    for (const [code, id] of Object.entries(warehouse))
      await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,active,created_by)
          VALUES(${id},${f.company},${code === 'smu' ? branch.smu : branch.pst},${`W-${code.toUpperCase()}`},
            ${`Gudang ${code}`},'{}',${code !== 'closed'},${owner.userId})`.execute(db);
    // smuOnly: one branch, no company scope.
    await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${smuOnly.userId}`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
        VALUES(${f.company},${smuOnly.userId},'BRANCH',${branch.smu},'ALLOW',${owner.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${owner.userId} FROM permissions
        WHERE code LIKE 'admin.stock_location.%'`.execute(db);
    const idempotency = new IdempotencyService();
    service = new StockLocationService(
      db,
      new AccessPolicyService(db),
      f.audit,
      f.outbox,
      idempotency,
    );
    const reference = new ReferenceMasterService(db, f.audit, idempotency, f.outbox),
      products = new ProductSkuService(db, f.audit, idempotency, f.outbox);
    const category = await reference.create('category', owner, randomUUID(), {
        code: 'LOC',
        name: 'Location test',
      }),
      unit = await reference.create('unit', owner, randomUUID(), {
        code: 'PCS',
        name: 'Pieces',
        dimension: 'COUNT',
        decimal_scale: 0,
      });
    const product = await products.createProduct(owner, randomUUID(), {
      code: 'LOC',
      name: 'Location test product',
      category_id: category.id,
    });
    sku = (
      await products.createSku(owner, randomUUID(), product.id, {
        sku: 'LOC-SKU',
        base_unit_id: unit.id,
      })
    ).id;
  }, 240_000);
  afterAll(async () => {
    await pg?.close();
  });

  const list = (actor: ActorContext, filters: Record<string, unknown> = {}) =>
    service.read(actor, { limit: 100, ...filters } as never);

  it('creates once per idempotency key, normalises the code, and writes audit + outbox', async () => {
    const key = randomUUID();
    const body = { warehouse_id: warehouse.pst, code: 'rak-a1', name: ' Rak A1 ' };
    const first = await service.create(owner, key, body);
    const replay = await service.create(owner, key, body);
    expect(replay).toEqual(first);
    expect(first).toMatchObject({ code: 'RAK-A1', active: true, version_no: 1 });
    const row = (await list(owner, { warehouse_id: warehouse.pst })).items[0]!;
    expect(row).toMatchObject({
      name: 'Rak A1',
      sellable: true,
      location_type: 'WAREHOUSE',
      warehouse_code: 'W-PST',
      branch_code: 'PST',
    });
    const evidence = await sql<{ audits: number; events: number }>`SELECT
        (SELECT count(*)::int FROM audit_logs WHERE company_id=${f.company} AND entity_id=${first.id}::uuid
          AND action='admin.stock_location.created') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE company_id=${f.company} AND aggregate_id=${first.id}::uuid
          AND event_type='admin.stock_location.created') AS events`.execute(pg.database);
    expect(evidence.rows[0]).toEqual({ audits: 1, events: 1 });
    await expect(
      service.create(owner, randomUUID(), { ...body, name: 'Lain' }),
    ).rejects.toMatchObject({ status: 409, code: 'CONFLICT' });
    await expect(
      service.create(owner, randomUUID(), { ...body, code: 'bad code' }),
    ).rejects.toThrow();
    await expect(
      service.create(owner, randomUUID(), {
        ...body,
        code: 'RAK-X',
        warehouse_id: warehouse.closed,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
  });

  it('keeps a branch-scoped actor inside its branch and needs the permission', async () => {
    const own = await service.create(smuOnly, randomUUID(), {
      warehouse_id: warehouse.smu,
      code: 'RAK-SMU-1',
      name: 'Rak SMU 1',
    });
    await expect(
      service.create(smuOnly, randomUUID(), {
        warehouse_id: warehouse.pst,
        code: 'RAK-SMU-X',
        name: 'X',
      }),
    ).rejects.toMatchObject({ status: 404 });
    const visible = (await list(smuOnly)).items.map((row) => row.code);
    expect(visible).toContain('RAK-SMU-1');
    expect(visible).not.toContain('RAK-A1');
    const pstRow = (await list(owner, { warehouse_id: warehouse.pst })).items[0]!;
    await expect(service.read(smuOnly, { limit: 1 } as never, pstRow.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      service.update(smuOnly, pstRow.id, randomUUID(), pstRow.version_no, {
        name: 'Bukan milikmu',
        sellable: false,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await list(owner)).items.map((row) => row.id)).toContain(own.id);
    await expect(list(noPermission)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      service.create(noPermission, randomUUID(), {
        warehouse_id: warehouse.pst,
        code: 'RAK-NP',
        name: 'NP',
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('updates with optimistic concurrency and replays the same command', async () => {
    const created = await service.create(owner, randomUUID(), {
      warehouse_id: warehouse.pst,
      code: 'RAK-B',
      name: 'Rak B',
    });
    const key = randomUUID();
    const change = { name: 'Rak B (display)', sellable: false };
    const updated = await service.update(owner, created.id, key, 1, change);
    expect(updated).toMatchObject({ id: created.id, version_no: 2 });
    expect(await service.update(owner, created.id, key, 1, change)).toEqual(updated);
    await expect(
      service.update(owner, created.id, randomUUID(), 1, { name: 'Basi', sellable: true }),
    ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    const row = (await service.read(owner, { limit: 1 } as never, created.id)).items[0]!;
    expect(row).toMatchObject({ name: 'Rak B (display)', sellable: false, version_no: 2 });
  });

  it('refuses to deactivate a location that still holds stock, then allows it once empty', async () => {
    const created = await service.create(owner, randomUUID(), {
      warehouse_id: warehouse.pst,
      code: 'RAK-C',
      name: 'Rak C',
    });
    const db = pg.database;
    await sql`INSERT INTO stock_balances(company_id,sku_id,stock_location_id,qty_balance,reserved_qty,created_by)
        VALUES(${f.company},${sku},${created.id},0,0,${owner.userId})`.execute(db);
    await sql`UPDATE stock_balances SET reserved_qty=1,version_no=version_no+1
        WHERE company_id=${f.company} AND sku_id=${sku} AND stock_location_id=${created.id}::uuid`.execute(
      db,
    );
    await expect(service.deactivate(owner, created.id, randomUUID(), 1, {})).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      fieldErrors: [expect.objectContaining({ code: 'HAS_STOCK' })],
    });
    await sql`UPDATE stock_balances SET reserved_qty=0,version_no=version_no+1
        WHERE company_id=${f.company} AND sku_id=${sku} AND stock_location_id=${created.id}::uuid`.execute(
      db,
    );
    const key = randomUUID();
    const done = await service.deactivate(owner, created.id, key, 1, {});
    expect(done).toMatchObject({ active: false, version_no: 2 });
    expect(await service.deactivate(owner, created.id, key, 1, {})).toEqual(done);
    await expect(service.deactivate(owner, created.id, randomUUID(), 2, {})).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
    });
    await expect(
      service.update(owner, created.id, randomUUID(), 2, { name: 'x', sellable: true }),
    ).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect((await list(owner, { active: false })).items.map((row) => row.code)).toContain('RAK-C');
    expect((await list(owner, { active: true })).items.map((row) => row.code)).not.toContain(
      'RAK-C',
    );
  });

  it('holds the direct route when an approval policy is configured', async () => {
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
        VALUES(${policy},${f.company},'admin','admin.stock_location.create','COMPANY',${f.company},'{}',now()-interval '1 day',${owner.userId})`.execute(
      pg.database,
    );
    await expect(
      service.create(owner, randomUUID(), {
        warehouse_id: warehouse.pst,
        code: 'RAK-POLICY',
        name: 'Policy',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    await sql`UPDATE approval_policies SET active=false WHERE id=${policy}`.execute(pg.database);
  });
});
