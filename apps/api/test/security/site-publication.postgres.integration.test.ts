import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicFixture } from '../helpers/public.fixture.js';
import { sitePreviewBrowser } from '../helpers/site-preview-browser.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PublicCatalogModule } from '../../src/modules/public-catalog/public-catalog.module.js';
import { SitePublicationService } from '../../src/modules/public-catalog/site-publication.service.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('PUB-ADM-001..002 / TECH-AC-PUB-001/005: situs read/preview native', () => {
  let f: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    service: SitePublicationService;
  beforeAll(async () => {
    f = await publicFixture({ host: 'review-site-preview.localhost' });
    await sql`UPDATE user_scopes SET scope_type='BRANCH',scope_id=${f.branch}
      WHERE company_id=${f.company} AND user_id=${f.branchOnly.userId} AND scope_type='COMPANY'`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
   SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
   WHERE code IN ('public.site.read','public.site.preview') ON CONFLICT DO NOTHING`.execute(f.db);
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
    service = app.get(SitePublicationService);
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
  });
  const candidate = () => ({
    profile: {
      name: 'Situs Data contoh',
      tagline: 'Informasi simulasi',
      about: 'Tentang toko contoh',
    },
    hero: { title: 'Selamat datang', body: 'Hubungi toko' },
    contact: { whatsapp: '6285642105222' },
    price_policy: { mode: 'CONTACT_FOR_PRICE' },
  });
  const post = (body: unknown, actor = f.actor) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/preview',
      headers: headers(actor),
      payload: body as Record<string, unknown>,
    });
  const snapshot = async () => ({
    counts: await f.counts(),
    settings: (
      await sql`SELECT to_jsonb(s) value FROM company_settings s WHERE company_id=${f.company} ORDER BY id`.execute(
        f.db,
      )
    ).rows,
  });
  it('PUB-ADM-001 read no-store, whitelist dan tidak memuat token/hash atau minimum price', async () => {
    await f.setting('public_site.private_canary', { secret: 'PRIVATE_SETTING_CANARY' });
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/publication/site',
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toMatch(/PRIVATE_|minimum_price|verification_token|token_hash/);
    expect(
      response.json<{ data: { publication: { enabled: boolean } } }>().data.publication.enabled,
    ).toBe(true);
  });
  it('PUB-ADM-002 projection bersama, preview true, normalisasi WA dan tanpa write', async () => {
    const before = await snapshot();
    const response = await post(candidate());
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const data = response.json<{
      data: { preview: boolean; canonical_url: string; contact: { whatsapp: string } };
    }>().data;
    expect(data.preview).toBe(true);
    expect(data.canonical_url).toBe('https://review-site-preview.localhost/');
    expect(data.contact.whatsapp).toBe('6285642105222');
    expect(response.body).not.toMatch(/minimum_price|cost|exact_stock|PRIVATE_/);
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-ADM unauthenticated ditolak', async () =>
    expect((await app.inject({ method: 'GET', url: '/api/v1/publication/site' })).statusCode).toBe(
      401,
    ));
  it('PUB-ADM kurang izin ditolak HTTP dan service', async () => {
    expect((await post(candidate(), f.checker)).statusCode).toBe(403);
    await expect(service.preview(f.checker, candidate())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
  it('PUB-ADM company spoof ditolak tanpa data', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/publication/site',
      headers: { ...headers(), 'x-company-id': randomUUID() },
    });
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain('Situs Data contoh');
  });
  it('PUB-ADM cakupan hanya cabang tidak memberi akses pengaturan perusahaan', async () => {
    await expect(service.read(f.branchOnly)).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(service.preview(f.branchOnly, candidate())).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    expect((await post(candidate(), f.branchOnly)).statusCode).toBe(403);
  });
  it('PUB-ADM DENY mengalahkan ALLOW pada HTTP dan service', async () => {
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${role},'Deny situs sintetis',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES(${f.company},${f.actor.userId},${role},${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code IN ('public.site.read','public.site.preview')`.execute(
      f.db,
    );
    try {
      expect((await post(candidate())).statusCode).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/publication/site', headers: headers() }))
          .statusCode,
      ).toBe(403);
      await expect(service.read(f.actor)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.preview(f.actor, candidate())).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND role_id=${role}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM branch DENY mengalahkan company ALLOW pada referensi candidate', async () => {
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${f.branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      for (const branchId of [f.branch, f.branch.toUpperCase()])
        expect(
          (
            await post({
              ...candidate(),
              price_policy: { mode: 'CONTACT_FOR_PRICE', branch_ids: [branchId] },
            })
          ).statusCode,
          `DENY harus berlaku untuk UUID ${branchId}`,
        ).toBe(403);
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='BRANCH' AND scope_id=${f.branch} AND effect='DENY'`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM nama kosong, markup, WA dan payload extra ditolak tanpa write', async () => {
    const before = await snapshot();
    for (const input of [
      { ...candidate(), profile: { name: '' } },
      { ...candidate(), profile: { name: '<script>bad</script>' } },
      { ...candidate(), contact: { whatsapp: 'unsafe' } },
      { ...candidate(), unknown: true },
    ])
      expect((await post(input)).statusCode).toBe(422);
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-ADM SHOW_PRICE serta gambar yang belum accepted/clean ditolak', async () => {
    for (const input of [
      {
        ...candidate(),
        price_policy: { mode: 'SHOW_PRICE', price_list_id: randomUUID(), branch_ids: [f.branch] },
      },
      { ...candidate(), profile: { name: 'Nama', logo_attachment_id: randomUUID() } },
    ])
      expect((await post(input)).statusCode).toBe(409);
  });
  it('PUB-ADM referensi cabang/produk salah perusahaan ditolak', async () => {
    for (const input of [
      { ...candidate(), price_policy: { mode: 'CONTACT_FOR_PRICE', branch_ids: [randomUUID()] } },
      { ...candidate(), featured_policy: { mode: 'MANUAL', product_ids: [randomUUID()] } },
    ])
      expect((await post(input)).statusCode).toBe(422);
  });
  it('PUB-ADM host revoked menghentikan preview tanpa write', async () => {
    await sql`UPDATE company_hostnames SET verification_status='REVOKED',version_no=version_no+1 WHERE id=${f.hostnameId}`.execute(
      f.db,
    );
    try {
      expect((await post(candidate())).statusCode).toBe(409);
    } finally {
      await sql`UPDATE company_hostnames SET verification_status='VERIFIED',version_no=version_no+1 WHERE id=${f.hostnameId}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM preview persis proyeksi anonim dengan candidate sama', async () => {
    const current = await service.read(f.actor);
    const base = Object.fromEntries(
      current.settings
        .filter((row) => row.valid && row.key !== 'public_site.publication')
        .map((row) => [row.key.slice('public_site.'.length), row.value]),
    );
    const preview = await service.preview(f.actor, base);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/public/site',
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
    expect(response.statusCode).toBe(200);
    const { preview: marker, ...data } = preview;
    expect(marker).toBe(true);
    expect(data).toEqual(response.json<{ data: unknown }>().data);
  });
  it('PUB-ADM preview situs belum diterbitkan tetap terlindungi dan nonpersistent', async () => {
    await sql`UPDATE company_settings SET value_json='{"enabled":false}'::jsonb,version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
      f.db,
    );
    const before = await f.counts();
    try {
      expect((await post(candidate())).statusCode).toBe(200);
      expect(await f.counts()).toEqual(before);
    } finally {
      await sql`UPDATE company_settings SET value_json='{"enabled":true}'::jsonb,version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-001..002 browser nyata: edit, respons tertunda, reload, izin read-only/DENY dan tiga ukuran', async () => {
    await sitePreviewBrowser(f);
  }, 120000);
});
