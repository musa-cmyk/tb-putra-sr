import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
)('PUB-ADM-001..004 / TECH-AC-PUB-001/005: situs non-price native/browser', () => {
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
   WHERE code IN ('public.site.read','public.site.preview','public.site.publish') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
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
  it('PUB-ADM-001..004 browser nyata: preview, konflik versi, publish/unpublish, izin dan tiga ukuran', async () => {
    await sitePreviewBrowser(f);
  }, 120000);
  const commandState = async () => {
    const current = await service.read(f.actor);
    const names = [
      'publication',
      'profile',
      'hero',
      'contact',
      'price_policy',
      'availability_policy',
      'featured_policy',
      'promotion',
      'analytics',
    ];
    const versions = Object.fromEntries(
      names.map((name) => [
        `public_site.${name}`,
        current.settings.find((row) => row.key === `public_site.${name}`)?.version_no ?? 0,
      ]),
    );
    return { version: current.publication.version_no, versions };
  };
  const publish = async (body = candidate(), key = randomUUID()) => {
    const current = await commandState();
    return service.command(f.actor, key, current.version, current.versions, true, body);
  };
  const anonymous = (path = 'site') =>
    app.inject({
      method: 'GET',
      url: '/api/v1/public/' + path,
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
  it('PUB-ADM-003 publish menutup history, versi tiap key, audit/outbox dan retry satu efek', async () => {
    const state = await commandState(),
      before = await snapshot(),
      key = randomUUID();
    const old = (
      await sql<{
        id: string;
        value_json: unknown;
      }>`SELECT id,value_json FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.profile' AND effective_to IS NULL AND active`.execute(
        f.db,
      )
    ).rows[0]!;
    const result = await service.command(
      f.actor,
      key,
      state.version,
      state.versions,
      true,
      candidate(),
    );
    expect(result.enabled).toBe(true);
    expect(result.version_no).toBeGreaterThan(state.version);
    expect(
      await service.command(f.actor, key, state.version, state.versions, true, candidate()),
    ).toEqual(result);
    expect((await anonymous()).json<{ data: { name: string } }>().data.name).toBe(
      'Situs Data contoh',
    );
    const history = (
      await sql<{
        value_json: unknown;
        effective_to: Date | null;
      }>`SELECT value_json,effective_to FROM company_settings WHERE id=${old.id}`.execute(f.db)
    ).rows[0]!;
    expect(history.value_json).toEqual(old.value_json);
    expect(history.effective_to).not.toBeNull();
    const after = await snapshot();
    for (const table of ['audit_logs', 'outbox_events', 'idempotency_keys'])
      expect(
        Number(after.counts.find((row) => row.table_name === table)?.count) -
          Number(before.counts.find((row) => row.table_name === table)?.count),
      ).toBe(1);
    for (const table of ['customers', 'inventory_ledger', 'stock_reservations'])
      expect(after.counts.find((row) => row.table_name === table)).toEqual(
        before.counts.find((row) => row.table_name === table),
      );
  });
  it('PUB-ADM-004 unpublish root saja; semua API anonim ditutup; retry satu efek', async () => {
    const state = await commandState(),
      key = randomUUID();
    const profile = (
      await sql`SELECT id,value_json,version_no,effective_to FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.profile' ORDER BY id`.execute(
        f.db,
      )
    ).rows;
    const result = await service.command(f.actor, key, state.version, state.versions, false);
    expect(result.enabled).toBe(false);
    expect(result.published_at).toBeNull();
    expect(await service.command(f.actor, key, state.version, state.versions, false)).toEqual(
      result,
    );
    expect(
      (
        await sql`SELECT id,value_json,version_no,effective_to FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.profile' ORDER BY id`.execute(
          f.db,
        )
      ).rows,
    ).toEqual(profile);
    for (const path of ['site', 'products', 'products/bata-demo', 'categories', 'branches'])
      expect((await anonymous(path)).statusCode).toBe(404);
    await publish();
  });
  it('PUB-ADM-003 versi root/key lama dan idempotency payload berbeda ditolak tanpa efek', async () => {
    const state = await commandState(),
      before = await snapshot();
    await expect(
      service.command(f.actor, randomUUID(), state.version + 1, state.versions, true, candidate()),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(
      service.command(
        f.actor,
        randomUUID(),
        state.version,
        { ...state.versions, 'public_site.hero': state.versions['public_site.hero']! + 1 },
        true,
        candidate(),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await snapshot()).toEqual(before);
    const key = randomUUID();
    await service.command(f.actor, key, state.version, state.versions, true, candidate());
    const after = await snapshot();
    await expect(
      service.command(f.actor, key, state.version, state.versions, true, {
        ...candidate(),
        profile: { name: 'Isi lain' },
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await snapshot()).toEqual(after);
  });
  it('PUB-ADM-003 dua writer hanya satu perubahan efektif', async () => {
    const state = await commandState(),
      before = await f.counts();
    const result = await Promise.allSettled([
      service.command(f.actor, randomUUID(), state.version, state.versions, true, candidate()),
      service.command(f.actor, randomUUID(), state.version, state.versions, true, candidate()),
    ]);
    expect(result.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(result.find((item) => item.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    const after = await f.counts();
    expect(
      Number(after.find((row) => row.table_name === 'idempotency_keys')?.count) -
        Number(before.find((row) => row.table_name === 'idempotency_keys')?.count),
    ).toBe(1);
  });
  it.each(['audit', 'outbox'] as const)(
    'PUB-ADM-003 failpoint %s rollback history, idempotency dan canonical',
    async (port) => {
      const before = await snapshot(),
        mock = vi
          .spyOn(service[port], 'append')
          .mockRejectedValueOnce(new Error('Failpoint Data contoh'));
      try {
        await expect(publish()).rejects.toThrow('Failpoint Data contoh');
        expect(await snapshot()).toEqual(before);
      } finally {
        mock.mockRestore();
      }
    },
  );
  it('PUB-ADM-003 setting locked dan future menolak sebelum write', async () => {
    const root = (
      await sql<{
        id: string;
      }>`SELECT id FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.publication' AND effective_to IS NULL AND active`.execute(
        f.db,
      )
    ).rows[0]!.id;
    await sql`UPDATE company_settings SET locked=true,version_no=version_no+1 WHERE id=${root}`.execute(
      f.db,
    );
    try {
      const before = await snapshot();
      await expect(publish()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`UPDATE company_settings SET locked=false,version_no=version_no+1 WHERE id=${root}`.execute(
        f.db,
      );
    }
    const future = randomUUID();
    await sql`INSERT INTO company_settings(id,company_id,setting_key,value_json,effective_from,created_by) VALUES(${future},${f.company},'public_site.contact','{}',now()+interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      const before = await snapshot();
      await expect(publish()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`UPDATE company_settings SET active=false,version_no=version_no+1 WHERE id=${future}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-003 perubahan policy harga tidak boleh bypass izin/approval', async () => {
    const state = await commandState(),
      before = await snapshot(),
      changed = { ...candidate(), price_policy: { mode: 'HIDDEN' } };
    await expect(
      service.command(f.actor, randomUUID(), state.version, state.versions, true, changed),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='public.price_policy.manage' ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    try {
      await expect(
        service.command(f.actor, randomUUID(), state.version, state.versions, true, changed),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN(SELECT id FROM permissions WHERE code='public.price_policy.manage')`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-003 policy approval aktif tetap menolak jalur langsung', async () => {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'public','public.site.publish','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      const before = await snapshot();
      await expect(publish()).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`UPDATE approval_policies SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-003 first-create tidak memakai ulang versi historis; v0 hanya absence', async () => {
    const state = await commandState();
    await sql`UPDATE company_settings SET active=false,version_no=version_no+1 WHERE company_id=${f.company} AND setting_key='public_site.publication' AND effective_to IS NULL AND active`.execute(
      f.db,
    );
    const absent = await commandState();
    expect(absent.version).toBe(0);
    const result = await service.command(
      f.actor,
      randomUUID(),
      0,
      absent.versions,
      true,
      candidate(),
    );
    expect(result.version_no).toBeGreaterThan(state.version);
    expect((await anonymous()).statusCode).toBe(200);
  });
  it('PUB-ADM-003/004 HTTP versi/body/key wajib, checker dan wrong scope ditolak', async () => {
    const state = await commandState();
    for (const payload of [
      { ...candidate(), expected_setting_versions: state.versions },
      { ...candidate(), expected_version: state.version },
      {
        ...candidate(),
        expected_version: state.version,
        expected_setting_versions: state.versions,
        unknown: true,
      },
    ])
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/publication/site/publish',
            headers: headers(),
            payload,
          })
        ).statusCode,
      ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/publication/site/unpublish',
          headers: headers(f.checker),
          payload: { expected_version: state.version, expected_setting_versions: state.versions },
        })
      ).statusCode,
    ).toBe(403);
    await expect(
      service.command(f.branchOnly, randomUUID(), state.version, state.versions, false),
    ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/publish',
      headers: { ...headers(), 'if-match': `"v${state.version}"`, 'idempotency-key': randomUUID() },
      payload: {
        ...candidate(),
        expected_version: state.version,
        expected_setting_versions: state.versions,
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers.etag).toMatch(/^"v[1-9]\d*"$/);
  });
  it.each(['publish', 'unpublish'] as const)(
    'PUB-ADM-003/004 %s menolak tanpa login, kurang izin, perusahaan palsu dan scope cabang',
    async (action) => {
      const state = await commandState();
      const payload = {
        ...(action === 'publish' ? candidate() : {}),
        expected_version: state.version,
        expected_setting_versions: state.versions,
      };
      const before = await snapshot();
      const attempts = [
        { headers: {}, status: 401 },
        { headers: headers(f.checker), status: 403 },
        { headers: { ...headers(), 'x-company-id': randomUUID() }, status: 403 },
        { headers: headers(f.branchOnly), status: 403 },
      ];
      for (const attempt of attempts) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/publication/site/${action}`,
          headers: { ...attempt.headers, 'idempotency-key': randomUUID() },
          payload,
        });
        expect(response.statusCode, response.body).toBe(attempt.status);
        expect(response.body).not.toMatch(/Situs Data contoh|setting_versions|PRIVATE_/);
      }
      await expect(
        service.command(
          f.checker,
          randomUUID(),
          state.version,
          state.versions,
          action === 'publish',
          candidate(),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const after = await snapshot();
      expect(after.settings).toEqual(before.settings);
      // Penolakan HTTP dicatat oleh guard; tidak boleh menghasilkan efek publikasi.
      expect(after.counts.filter((row) => row.table_name !== 'audit_logs')).toEqual(
        before.counts.filter((row) => row.table_name !== 'audit_logs'),
      );
    },
  );
  it.each(['publish', 'unpublish'] as const)(
    'PUB-ADM-003/004 %s memerlukan idempotency key dan header/body versi yang konsisten',
    async (action) => {
      const state = await commandState();
      const payload = {
        ...(action === 'publish' ? candidate() : {}),
        expected_version: state.version,
        expected_setting_versions: state.versions,
      };
      const before = await snapshot();
      for (const extra of [
        {},
        { 'idempotency-key': 'x'.repeat(129) },
        { 'idempotency-key': randomUUID(), 'if-match': `"v${state.version + 1}"` },
        { 'idempotency-key': randomUUID(), 'if-match': `W/"v${state.version}"` },
        { 'idempotency-key': randomUUID(), 'if-match': '"v2147483648"' },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: `/api/v1/publication/site/${action}`,
          headers: { ...headers(), ...extra },
          payload,
        });
        expect(response.statusCode, response.body).toBe(422);
      }
      expect(await snapshot()).toEqual(before);
    },
  );
  it('PUB-ADM-003 replay tidak melewati DENY terbaru', async () => {
    const state = await commandState(),
      key = randomUUID();
    await service.command(f.actor, key, state.version, state.versions, true, candidate());
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${role},'Deny publish sintetis',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES(${f.company},${f.actor.userId},${role},${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code='public.site.publish'`.execute(
      f.db,
    );
    try {
      const before = await snapshot();
      await expect(
        service.command(f.actor, key, state.version, state.versions, true, candidate()),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND role_id=${role}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-003 candidate invalid, referensi, gambar dan SHOW_PRICE tidak menulis canonical', async () => {
    const state = await commandState(),
      before = await snapshot();
    for (const [input, expected] of [
      [{ ...candidate(), profile: { name: '<script>bad</script>' } }, { name: 'ZodError' }],
      [
        { ...candidate(), featured_policy: { mode: 'MANUAL', product_ids: [randomUUID()] } },
        { code: 'VALIDATION_FAILED' },
      ],
      [
        { ...candidate(), price_policy: { mode: 'CONTACT_FOR_PRICE', branch_ids: [randomUUID()] } },
        { code: 'VALIDATION_FAILED' },
      ],
      [
        { ...candidate(), profile: { name: 'Gambar', logo_attachment_id: randomUUID() } },
        { code: 'STATE_CONFLICT' },
      ],
      [
        {
          ...candidate(),
          price_policy: { mode: 'SHOW_PRICE', price_list_id: randomUUID(), branch_ids: [f.branch] },
        },
        { code: 'STATE_CONFLICT' },
      ],
    ] as const) {
      await expect(
        service.command(f.actor, randomUUID(), state.version, state.versions, true, input),
      ).rejects.toMatchObject(expected);
      expect(await snapshot()).toEqual(before);
    }
  });
  it('PUB-ADM-003 branch DENY UUID kapital berlaku pada command', async () => {
    const state = await commandState();
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${f.branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      const before = await snapshot();
      await expect(
        service.command(f.actor, randomUUID(), state.version, state.versions, true, {
          ...candidate(),
          price_policy: { mode: 'CONTACT_FOR_PRICE', branch_ids: [f.branch.toUpperCase()] },
        }),
      ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='BRANCH' AND scope_id=${f.branch} AND effect='DENY'`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-004 approval aktif menutup unpublish langsung', async () => {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'public','public.site.unpublish','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      const state = await commandState(),
        before = await snapshot();
      await expect(
        service.command(f.actor, randomUUID(), state.version, state.versions, false),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    } finally {
      await sql`UPDATE approval_policies SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-003/004 nomor versi historis habis menolak kedua command tanpa efek', async () => {
    await sql`INSERT INTO company_settings(id,company_id,setting_key,value_json,effective_from,active,version_no,created_by) VALUES(${randomUUID()},${f.company},'public_site.publication','{}',now()-interval '2 days',false,2147483647,${f.actor.userId})`.execute(
      f.db,
    );
    const state = await commandState(),
      before = await snapshot();
    for (const publishing of [true, false]) {
      await expect(
        service.command(
          f.actor,
          randomUUID(),
          state.version,
          state.versions,
          publishing,
          publishing ? candidate() : undefined,
        ),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await snapshot()).toEqual(before);
    }
  });
});
