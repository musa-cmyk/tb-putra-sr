import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicFixture } from '../helpers/public.fixture.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PublicCatalogModule } from '../../src/modules/public-catalog/public-catalog.module.js';
import { ProductPublicationService } from '../../src/modules/public-catalog/product-publication.service.js';
import { SitePublicationService } from '../../src/modules/public-catalog/site-publication.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';

const ready =
  process.env.RUN_POSTGRES_INTEGRATION === 'true' ||
  (Boolean(process.env.PRICING_TEST_DATABASE_URL) &&
    process.env.PRICING_TEST_DISPOSABLE === 'true');
// PUB-EASY-01: many products at once, on a real PostgreSQL.
describe.skipIf(!ready)('PUB-ADM-019/020 isi katalog sekaligus', () => {
  let f: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    service: ProductPublicationService;
  beforeAll(async () => {
    f = await publicFixture({ host: `isi-${randomUUID().slice(0, 8)}.localhost` });
    await sql`UPDATE user_scopes SET scope_type='BRANCH',scope_id=${f.branch}
      WHERE company_id=${f.company} AND user_id=${f.branchOnly.userId} AND scope_type='COMPANY'`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('public.product.read','public.product.preview','public.product.publish','public.sku.publish','master.product.read','public.site.read','public.site.preview','public.site.publish')
      ON CONFLICT DO NOTHING`.execute(f.db);
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: f.db },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({
      imports: [Infra, IdentityAccessModule, PublicCatalogModule],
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
    service = app.get(ProductPublicationService);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
    'idempotency-key': randomUUID(),
  });
  const fresh = async () => {
    const master = new ProductSkuService(f.db, f.audit, new IdempotencyService(), f.outbox);
    const code = 'uji-' + randomUUID().slice(0, 8);
    const p = await master.createProduct(f.actor, randomUUID(), {
      code,
      name: code,
      category_id: f.product.category_id as string,
    });
    const s = await master.createSku(f.actor, randomUUID(), p.id, {
      sku: code,
      base_unit_id: f.unit.id,
    });
    return { id: p.id, skuId: s.id, state: await service.read(f.actor, p.id) };
  };
  const catalogList = (query = '', actor = f.actor) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/publication/products' + query,
      headers: headers(actor),
    });
  const bulk = (payload: object, extra: object = {}, actor = f.actor) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/publication/products/bulk',
      headers: { ...headers(actor), ...extra },
      payload,
    });
  it('PUB-ADM-019/020 menampilkan banyak barang sekaligus, alamat dibuat server, diaudit', async () => {
    const one = await fresh();
    const two = await fresh();
    await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1
      WHERE id=${two.skuId}`.execute(f.db);
    const key = { 'idempotency-key': randomUUID() };
    const body = { action: 'PUBLISH', product_ids: [one.id, two.id] };
    const first = await bulk(body, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().data).toMatchObject({
      changed: 1,
      skipped: [{ id: two.id, reason: 'NO_SELLABLE_SKU' }],
    });
    const state = await service.read(f.actor, one.id);
    expect(state).toMatchObject({
      public_enabled: true,
      public_slug: one.state.code.toLowerCase(),
    });
    expect(state.skus.every((s) => s.public_enabled)).toBe(true);
    // The same key answers the same and changes nothing.
    expect((await bulk(body, key)).json().data).toEqual(first.json().data);
    expect((await service.read(f.actor, one.id)).version_no).toBe(state.version_no);
    expect((await bulk(body)).json().data.changed).toBe(0);
    const audit = await sql<{ n: number }>`SELECT count(*)::int n FROM audit_logs
      WHERE company_id=${f.company} AND entity_id IN (${one.id},${one.skuId})
      AND action IN ('public.product.published','public.sku.published')`.execute(f.db);
    expect(audit.rows[0]!.n).toBe(2);
    const listed = (await catalogList('?q=' + one.state.code)).json().data;
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: one.id, public_enabled: true, showable: true });
    expect(Object.keys(listed.items[0]).join()).not.toMatch(/price|cost|stock|margin/u);
    const hide = await bulk({ action: 'UNPUBLISH', product_ids: [one.id] });
    expect(hide.json().data.changed).toBe(1);
    expect((await service.read(f.actor, one.id)).public_enabled).toBe(false);
  });
  it('PUB-ADM-020 tanpa daftar memproses 25 per langkah sampai habis; nama sama tidak bentrok', async () => {
    const twin = await fresh();
    const other = await fresh();
    await sql`UPDATE products SET name='Cat Tembok 5 kg',version_no=version_no+1 WHERE id IN (${twin.id},${other.id})`.execute(
      f.db,
    );
    let left = 1;
    for (let step = 0; left && step < 20; step += 1) {
      const { data } = (await bulk({ action: 'PUBLISH' })).json();
      expect(data.changed).toBeLessThanOrEqual(25);
      left = data.remaining;
    }
    expect(left).toBe(0);
    const slugs = [
      (await service.read(f.actor, twin.id)).public_slug,
      (await service.read(f.actor, other.id)).public_slug,
    ];
    expect(slugs).toContain('cat-tembok-5-kg');
    expect(new Set(slugs).size).toBe(2);
    expect((await catalogList()).json().data.counts.hidden).toBe(0);
  });
  it('PUB-ADM-019/020 menolak akun tanpa cakupan perusahaan, tanpa izin, dan isian asing', async () => {
    expect((await catalogList('', f.branchOnly)).statusCode).toBe(403);
    expect((await bulk({ action: 'PUBLISH' }, {}, f.branchOnly)).statusCode).toBe(403);
    expect((await bulk({ action: 'PUBLISH', product_ids: [] })).statusCode).toBe(422);
    expect((await bulk({ action: 'PUBLISH', company_id: f.company })).statusCode).toBe(422);
    await sql`UPDATE role_permissions rp SET effect='DENY' FROM permissions p
      WHERE rp.permission_id=p.id AND rp.role_id=${f.role} AND p.code='public.sku.publish'`.execute(
      f.db,
    );
    try {
      expect((await bulk({ action: 'PUBLISH' })).statusCode).toBe(403);
    } finally {
      await sql`UPDATE role_permissions rp SET effect='ALLOW' FROM permissions p
        WHERE rp.permission_id=p.id AND rp.role_id=${f.role} AND p.code='public.sku.publish'`.execute(
        f.db,
      );
    }
  });
  it('PUB-BRAND-01 merek hanya dari barang yang tampil; bisa disaring dan dicari', async () => {
    const shown = await fresh();
    const hidden = await fresh();
    for (const [id, code, name] of [
      [shown.id, 'CATKU', 'Catku Jaya'],
      [hidden.id, 'RAHASIA', 'Merek Tersembunyi'],
    ]) {
      const brand = randomUUID();
      await sql`INSERT INTO brands(id,company_id,code,name,created_by,updated_by)
        VALUES (${brand},${f.company},${code},${name},${f.actor.userId},${f.actor.userId})`.execute(
        f.db,
      );
      await sql`UPDATE products SET brand_id=${brand},version_no=version_no+1 WHERE id=${id}`.execute(
        f.db,
      );
    }
    expect((await bulk({ action: 'PUBLISH', product_ids: [shown.id] })).statusCode).toBe(200);
    const visit = async (path: string) => {
      const answer = await app.inject({
        method: 'GET',
        url: `/api/v1/public/${path}`,
        headers: { 'x-tbpsr-routed-host': f.host },
        remoteAddress: '127.0.0.1',
      });
      expect(answer.statusCode, answer.body).toBe(200);
      return answer.json().data;
    };
    const brands = await visit('brands');
    const mine = brands.filter((b: { code: string }) => ['CATKU', 'RAHASIA'].includes(b.code));
    expect(mine).toEqual([
      { code: 'CATKU', name: 'Catku Jaya', categories: [expect.objectContaining({})] },
    ]);
    const slugs = (rows: Array<{ slug: string }>) => rows.map((row) => row.slug);
    const slug = shown.state.code.toLowerCase();
    expect(slugs(await visit('products?brand=CATKU'))).toEqual([slug]);
    expect(slugs(await visit('products?q=catku'))).toEqual([slug]);
    expect(await visit('products?brand=RAHASIA')).toEqual([]);
    const listed = (await catalogList('?q=catku')).json().data.items;
    expect(listed).toEqual([expect.objectContaining({ id: shown.id, brand_name: 'Catku Jaya' })]);
  });
  it('PUB-FIRST-01 toko yang belum pernah terbit bisa menerbitkan situs; harga tetap "tanya toko"', async () => {
    const site = app.get(SitePublicationService);
    await sql`UPDATE company_settings SET active=false,version_no=version_no+1
      WHERE company_id=${f.company} AND setting_key LIKE 'public_site.%' AND active`.execute(f.db);
    const state = await site.read(f.actor);
    expect(state.publication).toMatchObject({ configured: false, version_no: 0 });
    const versions = Object.fromEntries(
      [
        'publication',
        'profile',
        'hero',
        'contact',
        'price_policy',
        'availability_policy',
        'featured_policy',
        'promotion',
        'analytics',
      ].map((name) => [`public_site.${name}`, 0]),
    );
    const publish = (mode: string) =>
      site.command(f.actor, randomUUID(), 0, versions, true, {
        profile: { name: 'Toko baru' },
        hero: {},
        contact: {},
        price_policy: { mode },
      });
    // Any other price rule still needs its own permission and approval path.
    await expect(publish('HIDDEN')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(publish('CONTACT_FOR_PRICE')).resolves.toMatchObject({ enabled: true });
    expect((await site.read(f.actor)).publication).toMatchObject({
      configured: true,
      enabled: true,
    });
  });
});
