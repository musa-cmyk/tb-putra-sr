import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { sql } from 'kysely';
import { signAccessToken } from '@tbpsr/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesReadFixture } from '../helpers/sales-read.fixture.js';
import { salesReadBrowser } from '../helpers/sales-read-browser.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { SalesModule } from '../../src/modules/sales/sales.module.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('SAL-01/03: fondasi baca Sales PostgreSQL', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof salesReadFixture>>,
    app: NestFastifyApplication,
    service: SalesReadService;
  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await salesReadFixture(pg.database);
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: pg.database },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({
      imports: [Infra, IdentityAccessModule, SalesModule],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(Application);
    app = await NestFactory.create<NestFastifyApplication>(
      Application,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    service = app.get(SalesReadService);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await pg?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
  });
  const get = (path = '', actor = f.actor) =>
    app.inject({ method: 'GET', url: '/api/v1/sales-orders' + path, headers: headers(actor) });
  const emptyList = {
    items: [],
    next_cursor: null,
    filter_options: {
      branches: [],
      customers: [],
      branches_truncated: false,
      customers_truncated: false,
    },
  };
  it('SAL-01/03 baca no-store, ETag, snapshot tanpa minimum/cost serta tanpa write', async () => {
    const before = await f.counts();
    const list = await get();
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json<{ data: { items: unknown[] } }>().data.items).toHaveLength(2);
    const detail = await get('/' + f.first);
    expect(detail.statusCode).toBe(200);
    expect(detail.headers.etag).toBe('"v1"');
    expect(detail.body).not.toMatch(/minimum_price|cost_snapshot|9\.99/);
    expect(
      detail.json<{ data: { allowed_commands: unknown[]; creation_available: boolean } }>().data,
    ).toMatchObject({ allowed_commands: [], creation_available: false });
    expect(await f.counts()).toEqual(before);
  });
  it('SAL-01 pagination setelah scope tidak mengulang dokumen', async () => {
    const first = (await get('?page_size=1')).json<{
      data: { items: Array<{ id: string }>; next_cursor: string };
    }>().data;
    const next = (await get('?page_size=1&cursor=' + first.next_cursor)).json<{
      data: { items: Array<{ id: string }> };
    }>().data;
    expect(next.items[0]!.id).not.toBe(first.items[0]!.id);
  });
  it('SAL-01 filter literal, status dan tanggal; extra field ditolak', async () => {
    expect(
      (await get('?search=DEMO-SO-001')).json<{ data: { items: unknown[] } }>().data.items,
    ).toHaveLength(1);
    expect(
      (await get('?search=%25')).json<{ data: { items: unknown[] } }>().data.items,
    ).toHaveLength(0);
    for (const query of [
      'status=OTHER',
      'page_size=101',
      'company_id=' + f.company,
      'from=2026-10-12T00:00:00Z&to=2026-10-11T00:00:00Z',
    ])
      expect((await get('?' + query)).statusCode).toBe(422);
  });
  it('AC-SAL-01-03 pilihan sebelum pagination dan gabungan filter UTC/customer/cabang tanpa write', async () => {
    const before = await f.counts();
    const first = await service.list(f.actor, { page_size: 1 });
    expect(first.filter_options).toEqual({
      branches: [{ id: f.branch, name: 'Cabang Sales Data contoh' }],
      customers: [{ id: f.customer.id, name: 'Pelanggan Sales Data contoh' }],
      branches_truncated: false,
      customers_truncated: false,
    });
    const last = await service.list(f.actor, { cursor: [f.first, f.second].sort().at(-1)! });
    expect(last.items).toEqual([]);
    expect(last.filter_options).toEqual(first.filter_options);
    const params = new URLSearchParams({
      branch_id: f.branch,
      customer_id: f.customer.id,
      status: 'DRAFT',
      from: '2026-10-12T03:04:00.000Z',
      to: '2026-10-12T03:04:00.000Z',
    });
    const response = await get('?' + params.toString());
    expect(response.statusCode).toBe(200);
    expect(
      response.json<{ data: { items: Array<{ id: string }> } }>().data.items.map((row) => row.id),
    ).toEqual([f.first]);
    expect(
      (await service.list(f.actor, { from: '2026-10-12T03:04:00.001Z' })).items.map(
        (row) => row.id,
      ),
    ).toEqual([f.second]);
    expect(
      (await service.list(f.actor, { search: 'Cabang Sales Data contoh' })).items,
    ).toHaveLength(2);
    expect(await service.list(f.actor, { search: '%' })).toEqual(emptyList);
    expect((await service.list(f.actor, { customer_id: randomUUID() })).items).toEqual([]);
    expect(await f.counts()).toEqual(before);
  });
  it('SAL-01/03 tanpa login, kurang izin, perusahaan palsu dan direct service ditolak', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/sales-orders' })).statusCode).toBe(401);
    expect((await get('', f.noPermission)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/sales-orders',
          headers: { ...headers(), 'x-company-id': randomUUID() },
        })
      ).statusCode,
    ).toBe(403);
    await expect(service.list(f.noPermission, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('SAL-01/03 scope cabang boleh membaca, DENY warehouse menutup seluruh dokumen sebelum pagination', async () => {
    expect((await get('', f.branchOnly)).statusCode).toBe(200);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'WAREHOUSE',${f.warehouse},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      expect(
        (await get('?page_size=1')).json<{ data: { items: unknown[]; next_cursor: null } }>().data,
      ).toEqual(emptyList);
      expect((await get('/' + f.first)).statusCode).toBe(404);
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='WAREHOUSE' AND scope_id=${f.warehouse} AND effect='DENY'`.execute(
        f.db,
      );
    }
  });
  it('SAL-01/03 read tidak memberi izin create; confirm/post dan state DB tetap ditutup', async () => {
    for (const suffix of ['', '/' + f.first + '/confirm', '/' + f.first + '/post'])
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/sales-orders' + suffix,
            headers: headers(),
            payload: {},
          })
        ).statusCode,
        // create and confirm exist and are permission-denied for a read-only actor; post is not a route.
      ).toBe(suffix.endsWith('/post') ? 404 : 403);
    await expect(
      sql`UPDATE sales_orders SET status='POSTED' WHERE id=${f.first}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM sales_orders WHERE id=${f.first}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it('SAL-01/03 ALLOW counter/gudang dan scope asing diterapkan sebelum membaca total', async () => {
    await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId}`.execute(
      f.db,
    );
    try {
      for (const [type, id, count] of [
        ['COUNTER', f.counter, 2],
        ['WAREHOUSE', f.warehouse, 2],
        ['BRANCH', randomUUID(), 0],
      ] as const) {
        await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},${type},${id},'ALLOW',${f.actor.userId})`.execute(
          f.db,
        );
        const scoped = await service.list(f.actor, {});
        expect(scoped.items).toHaveLength(count);
        expect(scoped.filter_options.branches).toHaveLength(count ? 1 : 0);
        expect(scoped.filter_options.customers).toHaveLength(count ? 1 : 0);
        expect((await get('/' + f.first)).statusCode).toBe(count ? 200 : 404);
        await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId}`.execute(
          f.db,
        );
      }
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId}`.execute(
        f.db,
      );
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'COMPANY',${f.company},'ALLOW',${f.actor.userId})`.execute(
        f.db,
      );
    }
  });
  it('SAL-01/03 DENY cabang/counter menang atas ALLOW perusahaan', async () => {
    for (const [type, id] of [
      ['BRANCH', f.branch],
      ['COUNTER', f.counter],
    ] as const) {
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},${type},${id},'DENY',${f.actor.userId})`.execute(
        f.db,
      );
      try {
        expect(
          (await get('?page_size=1')).json<{ data: { items: unknown[]; next_cursor: null } }>()
            .data,
        ).toEqual(emptyList);
        expect((await get('/' + f.first)).statusCode).toBe(404);
      } finally {
        await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type=${type} AND scope_id=${id} AND effect='DENY'`.execute(
          f.db,
        );
      }
    }
  });
  it('SALES-SCHEMA tanda adjustment mengikuti jenis; data contoh dibersihkan tanpa efek uang', async () => {
    const before = await f.counts();
    for (const [type, amount] of [
      ['DISCOUNT', 1],
      ['TAX', -1],
      ['FEE', -1],
    ] as const)
      await expect(
        sql`INSERT INTO sales_order_adjustments(id,company_id,sales_order_id,line_no,adjustment_type,code,calculation_type,amount) VALUES(${randomUUID()},${f.company},${f.first},1,${type},'DATA_CONTOH','DATA_CONTOH',${amount})`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    await f.db.transaction().execute(async (trx) => {
      for (const [line, type, amount] of [
        [1, 'DISCOUNT', -1],
        [2, 'TAX', 1],
        [3, 'FEE', 1],
      ] as const)
        await sql`INSERT INTO sales_order_adjustments(id,company_id,sales_order_id,line_no,adjustment_type,code,calculation_type,amount) VALUES(${randomUUID()},${f.company},${f.first},${line},${type},'DATA_CONTOH','DATA_CONTOH',${amount})`.execute(
          trx,
        );
    });
    try {
      expect(
        (await get('/' + f.first))
          .json<{ data: { adjustments: Array<{ amount: string }> } }>()
          .data.adjustments.map((line) => line.amount),
      ).toEqual(['-1.00', '1.00', '1.00']);
    } finally {
      await sql`DELETE FROM sales_order_adjustments WHERE company_id=${f.company} AND sales_order_id=${f.first}`.execute(
        f.db,
      );
    }
    expect(await f.counts()).toEqual(before);
  });
  it('SAL-03 ID perusahaan lain tidak terungkap', async () => {
    const other = await salesReadFixture(f.db);
    const before = await f.counts();
    const response = await get('/' + other.first);
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain(other.company);
    const list = await get();
    for (const hidden of [
      other.company,
      other.branch,
      other.customer.id,
      other.first,
      other.second,
    ])
      expect(list.body).not.toContain(hidden);
    expect(await f.counts()).toEqual(before);
  });
  it('SAL-03 DENY role menang atas ALLOW', async () => {
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${role},'Deny Sales Data contoh',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES(${f.company},${f.actor.userId},${role},${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code='sales.order.read'`.execute(
      f.db,
    );
    try {
      expect((await get()).statusCode).toBe(403);
      await expect(service.detail(f.actor, f.first)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND role_id=${role}`.execute(
        f.db,
      );
    }
  });
  it('SALES-SCHEMA scope FK, qty dan konversi exact ditolak tanpa partial row', async () => {
    const before = await f.counts();
    await expect(
      sql`UPDATE sales_order_items SET qty=0 WHERE sales_order_id=${f.first}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE sales_order_items SET conversion_to_base=2 WHERE sales_order_id=${f.first}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`UPDATE sales_orders SET customer_id=${randomUUID()} WHERE id=${f.first}`.execute(f.db),
    ).rejects.toMatchObject({ code: '23503' });
    expect(await f.counts()).toEqual(before);
  });
  it('SAL-01/03 pembaca tanpa izin master harga tetap scoped dan minimum/cost tersembunyi', async () => {
    expect(await service.access.hasPermission(f.checker, 'master.price_list.read')).toBe(false);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.read'`.execute(
      f.db,
    );
    try {
      const response = await get('/' + f.first, f.checker);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toMatch(/minimum_price|cost_snapshot|9\.99/);
    } finally {
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.checkerRole} AND permission_id IN(SELECT id FROM permissions WHERE code='sales.order.read')`.execute(
        f.db,
      );
    }
  });
  it('SAL-01 pilihan cabang/pelanggan dibatasi 100 dan dapat dipersempit tanpa bocor perusahaan lain', async () => {
    const cap = await salesReadFixture(f.db);
    for (let i = 0; i < 101; i++) {
      const customer = await cap.customerService.saveCustomer(
        cap.actor,
        randomUUID(),
        cap.input({ name: 'ZZ Pilihan ' + String(i).padStart(3, '0') + ' Data contoh' }),
      );
      const branch = randomUUID();
      await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch},${cap.company},${'LIMIT-' + i},${'ZZ Cabang ' + String(i).padStart(3, '0') + ' Data contoh'},'{}',${cap.actor.userId})`.execute(
        f.db,
      );
      const order = await cap.order('DEMO-LIMIT-' + i, { branch, counter: null, item: false });
      await sql`UPDATE sales_orders SET customer_id=${customer.id} WHERE id=${order}`.execute(f.db);
    }
    const before = await f.counts();
    const all = await service.list(cap.actor, {});
    expect(all.filter_options.customers).toHaveLength(100);
    expect(all.filter_options.customers_truncated).toBe(true);
    expect(all.filter_options.branches).toHaveLength(100);
    expect(all.filter_options.branches_truncated).toBe(true);
    const narrowed = await service.list(cap.actor, { search: 'ZZ Pilihan 100 Data contoh' });
    expect(narrowed.items).toHaveLength(1);
    expect(narrowed.filter_options.customers).toHaveLength(1);
    expect(narrowed.filter_options.customers[0]!.name).toBe('ZZ Pilihan 100 Data contoh');
    expect(narrowed.filter_options.customers_truncated).toBe(false);
    expect(narrowed.filter_options.branches_truncated).toBe(false);
    expect(narrowed.filter_options.branches[0]!.name).toBe('ZZ Cabang 100 Data contoh');
    const own = await service.list(f.actor, {});
    expect(JSON.stringify(own)).not.toContain('ZZ Pilihan');
    expect(await f.counts()).toEqual(before);
  }, 30000);
  it('AC-SAL-01-03/04 & PRD-ADM-008 browser nyata: filter, gagal/offline/pulih, bilingual, tema, print dan scope', async () => {
    await salesReadBrowser(f);
  }, 240000);
});
