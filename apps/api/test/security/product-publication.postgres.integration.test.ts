import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { publicFixture } from '../helpers/public.fixture.js';
import { publicationBrowser } from '../helpers/publication-browser.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PublicCatalogModule } from '../../src/modules/public-catalog/public-catalog.module.js';
import { ProductPublicationService } from '../../src/modules/public-catalog/product-publication.service.js';
import { BranchPublicationService } from '../../src/modules/public-catalog/branch-publication.service.js';
import { hoursSchema } from '../../src/modules/public-catalog/public-policy.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('PUB-ADM-005..014: transaksi dan HTTP native terisolasi', () => {
  let f: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    service: ProductPublicationService,
    branches: BranchPublicationService;
  beforeAll(async () => {
    f = await publicFixture({ host: 'review-admin-public.localhost' });
    await sql`UPDATE user_scopes SET scope_type='BRANCH',scope_id=${f.branch}
      WHERE company_id=${f.company} AND user_id=${f.branchOnly.userId} AND scope_type='COMPANY'`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('public.product.read','public.product.preview','public.product.publish','public.sku.publish','master.product.read','public.branch.read','public.branch.preview','public.branch.publish')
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
    branches = app.get(BranchPublicationService);
  }, 60000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    await f?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
    'idempotency-key': randomUUID(),
  });
  const candidate = (slug: string) => ({
    public_slug: slug,
    public_name: 'Produk Data contoh',
    public_description: 'Informasi sintetis aman',
  });
  const fresh = async (publishSku = true) => {
    const master = new ProductSkuService(f.db, f.audit, new IdempotencyService(), f.outbox);
    const name = 'uji-' + randomUUID().slice(0, 8);
    const p = await master.createProduct(f.actor, randomUUID(), {
      code: name,
      name,
      category_id: f.product.category_id as string,
    });
    const s = await master.createSku(f.actor, randomUUID(), p.id, {
      sku: name,
      base_unit_id: f.unit.id,
    });
    if (publishSku)
      await service.skuCommand(f.actor, randomUUID(), s.id, s.version_no, true, candidate(name));
    return {
      id: p.id,
      skuId: s.id,
      candidate: candidate(name),
      state: await service.read(f.actor, p.id),
    };
  };
  const publicGet = (slug: string) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/public/products/' + slug,
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
  const snapshot = async (id: string) => ({
    state: await service.read(f.actor, id),
    counts: await f.counts(),
  });
  const branchCandidate = async () => {
    const row = await branches.read(f.actor, f.branch);
    return {
      public_whatsapp: row.public_whatsapp,
      public_map_url: row.public_map_url,
      business_hours_json: row.business_hours_json,
    };
  };
  const branchSnapshot = async () => ({
    state: await branches.read(f.actor, f.branch),
    counts: await f.counts(),
  });
  it('PUB-ADM-011/012: HTTP baca, preview whitelist/no-store, tidak menyimpan', async () => {
    const r = await app.inject({
      method: 'GET',
      url: `/api/v1/branches/${f.branch}/publication`,
      headers: headers(),
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toMatch(/^"v\d+"$/);
    const before = await branchSnapshot();
    const preview = await app.inject({
      method: 'POST',
      url: `/api/v1/branches/${f.branch}/publication/preview`,
      headers: headers(),
      payload: await branchCandidate(),
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['cache-control']).toBe('no-store');
    expect(preview.json<{ data: { preview: boolean } }>().data.preview).toBe(true);
    expect(preview.body).not.toMatch(/PRIVATE_|company_id|address_json|version_no/);
    expect(await branchSnapshot()).toEqual(before);
  });
  it('PUB-ADM-013/014: publish/unpublish HTTP, retry satu efek, anonim langsung berubah', async () => {
    const row = await branches.read(f.actor, f.branch),
      key = randomUUID(),
      request = {
        method: 'POST' as const,
        url: `/api/v1/branches/${f.branch}/publication/publish`,
        headers: { ...headers(), 'idempotency-key': key, 'if-match': `"v${row.version_no}"` },
        payload: await branchCandidate(),
      };
    const before = await f.counts(),
      published = await app.inject(request);
    expect(published.statusCode).toBe(200);
    expect((await app.inject(request)).json<{ data: Record<string, unknown> }>().data).toEqual(
      published.json<{ data: Record<string, unknown> }>().data,
    );
    const after = await f.counts();
    for (const table of ['audit_logs', 'outbox_events', 'idempotency_keys'])
      expect(
        Number(after.find((r) => r.table_name === table)?.count) -
          Number(before.find((r) => r.table_name === table)?.count),
      ).toBe(1);
    const current = published.json<{ data: { version_no: number } }>().data;
    const hidden = await app.inject({
      method: 'POST',
      url: `/api/v1/branches/${f.branch}/publication/unpublish`,
      headers: { ...headers(), 'if-match': `"v${current.version_no}"` },
      payload: {},
    });
    expect(hidden.statusCode).toBe(200);
    const publicBranches = await app.inject({
      method: 'GET',
      url: '/api/v1/public/branches',
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
    expect(publicBranches.json<{ data: unknown[] }>().data).toEqual([]);
    const product = await publicGet('bata-demo');
    expect(product.json<{ data: { branches: unknown[] } }>().data.branches).toEqual([]);
  });
  it('PUB-MAP-01: alamat diubah saat terbit, bagian lain tetap, dan tanpa isian tidak berubah', async () => {
    const row = await branches.read(f.actor, f.branch),
      stored = row.address_json as Record<string, unknown>;
    const edited = {
      ...(await branchCandidate()),
      public_map_url: 'https://www.google.com/maps?q=-7.5,110.7',
      address: {
        line1: 'Jalan Uji 1',
        village: 'Desa Uji',
        district: null,
        city: 'Kota Uji',
        province: null,
        postal_code: null,
      },
    };
    const preview = await branches.preview(f.actor, f.branch, edited);
    expect(preview).toMatchObject({
      address: { line1: 'Jalan Uji 1', line2: 'Desa Uji', city: 'Kota Uji', postal_code: null },
      map_point: { latitude: -7.5, longitude: 110.7 },
    });
    expect((await branches.read(f.actor, f.branch)).address_json).toEqual(stored);
    const saved = await branches.command(
      f.actor,
      randomUUID(),
      f.branch,
      row.version_no,
      true,
      edited,
    );
    expect(saved.address_json).toEqual({
      private_note: stored.private_note,
      line1: 'Jalan Uji 1',
      village: 'Desa Uji',
      city: 'Kota Uji',
    });
    const again = await branches.command(f.actor, randomUUID(), f.branch, saved.version_no, true, {
      ...(await branchCandidate()),
    });
    expect(again.address_json).toEqual(saved.address_json);
    await sql`UPDATE branches SET address_json=${JSON.stringify(stored)}::jsonb,public_map_url=${row.public_map_url},
      public_enabled=${row.public_enabled},version_no=version_no+1 WHERE id=${f.branch}`.execute(
      f.db,
    );
  });
  it.each(['read', 'preview', 'publish', 'unpublish'])(
    'PUB-ADM-011..014: tanpa sesi/izin menolak cabang %s',
    async (action) => {
      const method = action === 'read' ? 'GET' : 'POST',
        url = `/api/v1/branches/${f.branch}/publication${action === 'read' ? '' : '/' + action}`,
        payload = method === 'POST' ? {} : undefined;
      expect((await app.inject({ method, url, payload })).statusCode).toBe(401);
      expect(
        (await app.inject({ method, url, payload, headers: headers(f.checker) })).statusCode,
      ).toBe(403);
    },
  );
  it('PUB-ADM-011: cakupan cabang DENY mengalahkan perusahaan ALLOW; tenant lain tersembunyi', async () => {
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.actor.userId},'BRANCH',${f.branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      for (const id of [
        f.branch,
        f.branch.toUpperCase(),
        `{${f.branch.toUpperCase()}}`,
        f.branch.replaceAll('-', ''),
      ])
        await expect(branches.read(f.actor, id)).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/branches/${f.branch.toUpperCase()}/publication`,
            headers: headers(),
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='BRANCH' AND scope_id=${f.branch} AND effect='DENY'`.execute(
        f.db,
      );
    }
    await expect(branches.read(f.actor, randomUUID())).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(branches.read(f.branchOnly, f.branch)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
  });
  it('PUB-ADM-013: versi lama/idempotency konflik dan dua perintah bersamaan', async () => {
    const row = await branches.read(f.actor, f.branch),
      candidate = await branchCandidate(),
      before = await branchSnapshot();
    await expect(
      branches.command(f.actor, randomUUID(), f.branch, row.version_no + 1, true, candidate),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await branchSnapshot()).toEqual(before);
    const key = randomUUID();
    const saved = await branches.command(f.actor, key, f.branch, row.version_no, true, candidate);
    await expect(
      branches.command(f.actor, key, f.branch, row.version_no, true, {
        ...candidate,
        public_whatsapp: '6281111111111',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const results = await Promise.allSettled([
      branches.command(f.actor, randomUUID(), f.branch, saved.version_no, true, candidate),
      branches.command(f.actor, randomUUID(), f.branch, saved.version_no, true, candidate),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });
  it('PUB-ADM-013: kegagalan outbox rollback semua efek', async () => {
    const row = await branches.read(f.actor, f.branch),
      before = await branchSnapshot(),
      candidate = await branchCandidate(),
      spy = vi
        .spyOn(branches.outbox, 'append')
        .mockRejectedValueOnce(new Error('Branch gagal sintetis'));
    try {
      await expect(
        branches.command(f.actor, randomUUID(), f.branch, row.version_no, true, candidate),
      ).rejects.toThrow('Branch gagal sintetis');
    } finally {
      spy.mockRestore();
    }
    expect(await branchSnapshot()).toEqual(before);
  });
  it('PUB-ADM-012/013: jadwal tidak lengkap, interval overlap, map palsu, payload ekstra ditolak', async () => {
    const candidate = await branchCandidate(),
      row = await branches.read(f.actor, f.branch);
    const hours = hoursSchema.parse(candidate.business_hours_json),
      before = await branchSnapshot();
    for (const bad of [
      {
        ...candidate,
        business_hours_json: {
          timezone: 'Asia/Jakarta',
          weekly: { MONDAY: [] },
          holiday_overrides: [],
        },
      },
      { ...candidate, public_map_url: 'https://evil.test/maps' },
      { ...candidate, public_whatsapp: 'javascript:alert(1)' },
      { ...candidate, public_enabled: true },
      {
        ...candidate,
        business_hours_json: {
          ...hours,
          weekly: {
            ...hours.weekly,
            MONDAY: [
              { open: '08:00', close: '12:00' },
              { open: '11:00', close: '13:00' },
            ],
          },
        },
      },
      {
        ...candidate,
        business_hours_json: {
          ...hours,
          weekly: { ...hours.weekly, MONDAY: [{ open: '20:00', close: '02:00' }] },
        },
      },
      {
        ...candidate,
        business_hours_json: {
          ...hours,
          holiday_overrides: [{ date: '2026-02-30', closed: true, label: 'Tanggal tidak sah' }],
        },
      },
    ]) {
      const result = await app.inject({
        method: 'POST',
        url: `/api/v1/branches/${f.branch}/publication/publish`,
        headers: { ...headers(), 'if-match': `"v${row.version_no}"` },
        payload: bad,
      });
      expect(result.statusCode).toBe(422);
    }
    expect(await branchSnapshot()).toEqual(before);
  });
  it('PUB-ADM-012/013: cabang nonaktif menolak preview/publish, penarikan tetap aman', async () => {
    const candidate = await branchCandidate();
    await sql`UPDATE branches SET active=false,version_no=version_no+1 WHERE id=${f.branch}`.execute(
      f.db,
    );
    try {
      const row = await branches.read(f.actor, f.branch);
      await expect(branches.preview(f.actor, f.branch, candidate)).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      await expect(
        branches.command(f.actor, randomUUID(), f.branch, row.version_no, true, candidate),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await branches.command(f.actor, randomUUID(), f.branch, row.version_no, false);
    } finally {
      await sql`UPDATE branches SET active=true,version_no=version_no+1 WHERE id=${f.branch}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-005..014: browser nyata, preview tertunda, konflik versi, publikasi dan penarikan', async () => {
    const p = await fresh(false);
    await publicationBrowser(f, p.id, p.skuId, p.candidate.public_slug);
  }, 120000);
  it('PUB-ADM-007..010: enam route nyata, publish/unpublish produk dan SKU melalui HTTP', async () => {
    const p = await fresh(false);
    const post = async (path: string, version: number, payload: unknown) => {
      const r = await app.inject({
        method: 'POST',
        url: '/api/v1/' + path,
        headers: { ...headers(), 'if-match': `"v${version}"` },
        payload,
      });
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      return r.json<{ data: { version_no: number } }>().data;
    };
    const sku = await post(`skus/${p.skuId}/publication/publish`, p.state.skus[0]!.version_no, {
      parent_candidate: p.candidate,
    });
    const preview = await app.inject({
      method: 'POST',
      url: `/api/v1/products/${p.id}/publication/preview`,
      headers: headers(),
      payload: p.candidate,
    });
    expect(preview.statusCode).toBe(200);
    const product = await post(
      `products/${p.id}/publication/publish`,
      p.state.version_no,
      p.candidate,
    );
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(200);
    await post(`products/${p.id}/publication/unpublish`, product.version_no, {});
    await post(`skus/${p.skuId}/publication/unpublish`, sku.version_no, {});
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(404);
  });
  it('PUB-ADM-011/013: service tidak melewati izin yang ditolak', async () => {
    const row = await branches.read(f.actor, f.branch);
    await expect(branches.read(f.checker, f.branch)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      branches.command(f.checker, randomUUID(), f.branch, row.version_no, false),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('PUB-ADM-007: expected_version di body sah tanpa header, sesuai kontrak mutable resource', async () => {
    const p = await fresh();
    const result = await app.inject({
      method: 'POST',
      url: `/api/v1/products/${p.id}/publication/publish`,
      headers: headers(),
      payload: { ...p.candidate, expected_version: p.state.version_no },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json<{ data: { version_no: number } }>().data.version_no).toBe(
      p.state.version_no + 1,
    );
  });
  it('PUB-ADM-005: DI, whitelist protected, ETag dan no-store', async () => {
    const p = await fresh();
    const r = await app.inject({
      method: 'GET',
      url: `/api/v1/products/${p.id}/publication`,
      headers: headers(),
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe(`"v${p.state.version_no}"`);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      id: p.id,
      public_enabled: false,
      image_classification: null,
    });
  });
  it('PUB-ADM-006: preview memakai proyeksi anonim tanpa menulis canonical/audit/outbox/idempotency/ledger', async () => {
    const p = await fresh(),
      before = await snapshot(p.id);
    const r = await app.inject({
      method: 'POST',
      url: `/api/v1/products/${p.id}/publication/preview`,
      headers: headers(),
      payload: p.candidate,
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      preview: true,
      slug: p.candidate.public_slug,
      price: { mode: 'CONTACT_FOR_PRICE' },
    });
    expect(r.body).not.toMatch(/company_id|minimum_price|PRIVATE_|version_no/);
    expect(await snapshot(p.id)).toEqual(before);
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(404);
  });
  it('PUB-ADM-007: publish canonical, audit/outbox dan retry menghasilkan satu efek', async () => {
    const p = await fresh(),
      key = randomUUID();
    const before = await f.counts();
    const result = await service.command(f.actor, key, p.id, p.state.version_no, true, p.candidate);
    expect(result.public_enabled).toBe(true);
    expect(result.version_no).toBe(p.state.version_no + 1);
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(200);
    expect(
      await service.command(f.actor, key, p.id, p.state.version_no, true, p.candidate),
    ).toEqual(result);
    const after = await f.counts();
    for (const table of ['inventory_ledger', 'stock_reservations', 'customers'])
      expect(after.find((r) => r.table_name === table)).toEqual(
        before.find((r) => r.table_name === table),
      );
    for (const table of ['audit_logs', 'outbox_events', 'idempotency_keys'])
      expect(
        Number(after.find((r) => r.table_name === table)?.count) -
          Number(before.find((r) => r.table_name === table)?.count),
      ).toBe(1);
  });
  it('PUB-ADM-008: unpublish segera menolak anonim, slug historis tidak dapat diganti', async () => {
    const p = await fresh();
    const published = await service.command(
      f.actor,
      randomUUID(),
      p.id,
      p.state.version_no,
      true,
      p.candidate,
    );
    const hidden = await service.command(f.actor, randomUUID(), p.id, published.version_no, false);
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(404);
    await expect(
      service.command(f.actor, randomUUID(), p.id, hidden.version_no, true, {
        ...p.candidate,
        public_slug: 'url-baru',
      }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      sql`UPDATE products SET public_slug='url-baru',version_no=version_no+1 WHERE id=${p.id}`.execute(
        f.db,
      ),
    ).rejects.toThrow();
  });
  it('PUB-ADM-009/010: SKU terakhir disembunyikan menutup detail; pemulihan visibilitas langsung', async () => {
    const p = await fresh();
    await service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, p.candidate);
    const state = await service.read(f.actor, p.id);
    const hidden = await service.skuCommand(
      f.actor,
      randomUUID(),
      p.skuId,
      state.skus[0]!.version_no,
      false,
    );
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(404);
    await service.skuCommand(f.actor, randomUUID(), p.skuId, hidden.version_no, true);
    expect((await publicGet(p.candidate.public_slug)).statusCode).toBe(200);
  });
  it.each(['read', 'preview', 'publish', 'unpublish'])(
    'PUB-ADM-005..008: tanpa sesi/izin menolak %s',
    async (action) => {
      const p = await fresh();
      const method = action === 'read' ? 'GET' : 'POST';
      const url = `/api/v1/products/${p.id}/publication${action === 'read' ? '' : '/' + action}`;
      expect(
        (await app.inject({ method, url, payload: method === 'POST' ? p.candidate : undefined }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method,
            url,
            headers: headers(f.checker),
            payload: method === 'POST' ? p.candidate : undefined,
          })
        ).statusCode,
      ).toBe(403);
    },
  );
  it('PUB-ADM: company salah dan scope hanya cabang ditolak, ID tenant lain tidak terbaca', async () => {
    const p = await fresh();
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/products/${p.id}/publication`,
          headers: { ...headers(), 'x-company-id': randomUUID() },
        })
      ).statusCode,
    ).toBe(403);
    await expect(service.read(f.branchOnly, p.id)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    await expect(service.read(f.actor, randomUUID())).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    const other = await sql<{
      id: string;
    }>`SELECT id FROM products WHERE company_id<>${f.company} LIMIT 1`.execute(f.db);
    expect(other.rows[0]).toBeDefined();
    await expect(service.read(f.actor, other.rows[0]!.id)).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });
  it('PUB-ADM: DENY mengalahkan ALLOW pada service dan HTTP', async () => {
    const p = await fresh(),
      role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${role},'Deny sintetis',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,created_by) VALUES(${f.company},${f.actor.userId},${role},${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code='public.product.publish'`.execute(
      f.db,
    );
    try {
      await expect(
        service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, p.candidate),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      await sql`DELETE FROM user_roles WHERE company_id=${f.company} AND role_id=${role}`.execute(
        f.db,
      );
    }
  });
  it('PUB-ADM-007: versi wajib, header/body sesuai; input ekstra ditolak', async () => {
    const p = await fresh(),
      url = `/api/v1/products/${p.id}/publication/publish`;
    for (const [extra, payload] of [
      [{}, p.candidate],
      [
        { 'if-match': `"v${p.state.version_no}"` },
        { ...p.candidate, expected_version: p.state.version_no + 1 },
      ],
      [{ 'if-match': `"v${p.state.version_no}"` }, { ...p.candidate, company_id: f.company }],
    ] as const)
      expect(
        (await app.inject({ method: 'POST', url, headers: { ...headers(), ...extra }, payload }))
          .statusCode,
      ).toBe(422);
  });
  it('PUB-ADM-007: versi lama dan idempotency konflik tidak menyimpan perubahan', async () => {
    const p = await fresh(),
      before = await snapshot(p.id);
    await expect(
      service.command(f.actor, randomUUID(), p.id, p.state.version_no + 1, true, p.candidate),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await snapshot(p.id)).toEqual(before);
    const key = randomUUID();
    await service.command(f.actor, key, p.id, p.state.version_no, true, p.candidate);
    const after = await snapshot(p.id);
    await expect(
      service.command(f.actor, key, p.id, p.state.version_no, true, {
        ...p.candidate,
        public_name: 'Berbeda',
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await snapshot(p.id)).toEqual(after);
  });
  it('PUB-ADM-007: dua perintah bersamaan menghasilkan satu commit dan satu konflik versi', async () => {
    const p = await fresh();
    const results = await Promise.allSettled([
      service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, p.candidate),
      service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, p.candidate),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected');
    expect(failed && failed.status === 'rejected' && failed.reason).toMatchObject({
      code: 'VERSION_CONFLICT',
    });
  });
  it('PUB-ADM-007: kegagalan outbox rollback target, audit, versi dan idempotency', async () => {
    const p = await fresh(),
      before = await snapshot(p.id);
    const spy = vi
      .spyOn(service.outbox, 'append')
      .mockRejectedValueOnce(new Error('Kegagalan sintetis'));
    try {
      await expect(
        service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, p.candidate),
      ).rejects.toThrow('Kegagalan sintetis');
    } finally {
      spy.mockRestore();
    }
    expect(await snapshot(p.id)).toEqual(before);
  });
  it('PUB-ADM-007/009: tanpa SKU publik dan tanpa parent candidate ditolak', async () => {
    const p = await fresh(false);
    await expect(service.preview(f.actor, p.id, p.candidate)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    await expect(
      service.skuCommand(f.actor, randomUUID(), p.skuId, p.state.skus[0]!.version_no, true),
    ).rejects.toMatchObject({ status: 422 });
  });
  it('PUB-ADM-007: slug dipakai produk lain ditolak', async () => {
    const p = await fresh();
    await expect(
      service.command(f.actor, randomUUID(), p.id, p.state.version_no, true, {
        ...p.candidate,
        public_slug: 'bata-demo',
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });
  it.each(['product', 'category', 'sku', 'unit', 'sales'])(
    'PUB-ADM: master %s tidak layak menolak publikasi',
    async (kind) => {
      const p = await fresh();
      if (kind === 'product')
        await sql`UPDATE products SET active=false,version_no=version_no+1 WHERE id=${p.id}`.execute(
          f.db,
        );
      if (kind === 'category')
        await sql`UPDATE categories SET active=false,version_no=version_no+1 WHERE id=${f.product.category_id}`.execute(
          f.db,
        );
      if (kind === 'unit')
        await sql`UPDATE units SET active=false,version_no=version_no+1 WHERE id=${f.unit.id}`.execute(
          f.db,
        );
      if (kind === 'sku')
        await sql`UPDATE product_skus SET active=false,version_no=version_no+1 WHERE id=${p.skuId}`.execute(
          f.db,
        );
      if (kind === 'sales')
        await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE id=${p.skuId}`.execute(
          f.db,
        );
      try {
        const current = await service.read(f.actor, p.id);
        await expect(
          service.command(f.actor, randomUUID(), p.id, current.version_no, true, p.candidate),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      } finally {
        if (kind === 'category')
          await sql`UPDATE categories SET active=true,version_no=version_no+1 WHERE id=${f.product.category_id}`.execute(
            f.db,
          );
        if (kind === 'unit')
          await sql`UPDATE units SET active=true,version_no=version_no+1 WHERE id=${f.unit.id}`.execute(
            f.db,
          );
      }
    },
  );
});
