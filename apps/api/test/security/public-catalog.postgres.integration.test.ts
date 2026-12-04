import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { sql } from 'kysely';
import { chromium, type Browser } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../../src/main.js';
import { publicFixture } from '../helpers/public.fixture.js';
import { SitePublicationService } from '../../src/modules/public-catalog/site-publication.service.js';
import { PublicCatalogService } from '../../src/modules/public-catalog/public-catalog.service.js';

interface ProductListEnvelope {
  data: Array<{ slug: string }>;
  meta: { next_cursor: string };
}
interface ProductEnvelope {
  data: { description: string; price: { mode: string } };
}

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('PUB-API-001..005: PostgreSQL, API nyata dan browser sintetis', () => {
  let fixture: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    browser: Browser | undefined,
    web: ChildProcess | undefined;
  let origin: string,
    webLogs = '';
  const output = process.env.LOCAL_REVIEW_PUBLIC_OUTPUT;
  const root = process.cwd();
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'GET',
      url: '/api/v1/public/' + path,
      headers: { 'x-tbpsr-routed-host': fixture.host, ...headers },
      remoteAddress: '127.0.0.1',
    });
  beforeAll(async () => {
    if (!output || !resolve(output).startsWith(resolve(root, '.local/local-review')))
      throw new Error('Folder bukti terisolasi wajib tersedia');
    fixture = await publicFixture();
    const config = fixture.config;
    Object.assign(process.env, {
      NODE_ENV: 'test',
      APP_ENV: 'test',
      DATABASE_URL: process.env.PRICING_TEST_DATABASE_URL,
      API_ALLOWED_ORIGINS: 'http://review-public.localhost',
      TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
      JWT_ISSUER: config.jwt.issuer,
      JWT_AUDIENCE: config.jwt.audience,
      JWT_PRIVATE_KEY_PEM: config.jwt.privateKeyPem,
      JWT_PUBLIC_KEY_PEM: config.jwt.publicKeyPem,
      TOKEN_HMAC_KEY_ID: config.tokenHmac.keyId,
      TOKEN_HMAC_KEY_BASE64: config.tokenHmac.key.toString('base64'),
      ENCRYPTION_KEY_ID: config.encryption.keyId,
      ENCRYPTION_KEY_BASE64: config.encryption.key.toString('base64'),
      PASSWORD_PEPPER_ID: config.password.pepperId,
      PASSWORD_PEPPER: config.password.pepper,
    });
    app = await bootstrap();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpAdapter().getInstance().server.address();
    const nodeEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env))
      if (
        value &&
        /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata)$/i.test(
          key,
        )
      )
        nodeEnv[key] = value;
    const probe = createServer();
    await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((done) => probe.close(() => done()));
    origin = `http://${fixture.host}:${port}`;
    web = spawn(
      process.execPath,
      [
        'apps/public-web/node_modules/next/dist/bin/next',
        'start',
        'apps/public-web',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      {
        cwd: root,
        env: {
          ...nodeEnv,
          NODE_ENV: 'production',
          INTERNAL_API_BASE: `http://127.0.0.1:${address.port}`,
          NEXT_TELEMETRY_DISABLED: '1',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    web.stdout?.on('data', (data) => {
      webLogs += String(data);
    });
    web.stderr?.on('data', (data) => {
      webLogs += String(data);
    });
    const deadline = Date.now() + 60000;
    while (true) {
      if (web.exitCode !== null)
        throw new Error('Server publik uji berhenti: ' + webLogs.slice(-2000));
      try {
        if (
          (
            await fetch(`http://127.0.0.1:${port}/health/live`, {
              signal: AbortSignal.timeout(1000),
            })
          ).ok
        )
          break;
      } catch {
        /* readiness */
      }
      if (Date.now() > deadline)
        throw new Error('Server publik uji tidak siap: ' + webLogs.slice(-2000));
      await new Promise((done) => setTimeout(done, 150));
    }
    browser = await chromium.launch({ headless: true });
  }, 120000);
  afterAll(async () => {
    await browser?.close();
    if (web && web.exitCode === null) {
      const ended = once(web, 'exit');
      web.kill();
      await Promise.race([
        ended,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Server uji gagal berhenti')), 5000),
        ),
      ]);
    }
    await app?.close();
    await fixture?.close();
  }, 20000);
  it('PUB-AC-001/004: site hanya memuat whitelist yang telah dipublikasikan', async () => {
    const response = await get('site');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json<{ data: { name: string } }>().data.name).toContain('Demo Sintetis');
    expect(response.body).not.toMatch(/PRIVATE_|minimum_price|company_id|price_list_id/);
  });
  it('PUB-AC-002/003/004: hanya tiga produk eligible; tidak ada UUID, floor, stok atau catatan internal', async () => {
    const response = await get('products');
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json<ProductListEnvelope>()
        .data.map((p: { slug: string }) => p.slug)
        .sort(),
    ).toEqual(['bata-demo', 'pasir-demo', 'semen-demo']);
    expect(JSON.stringify(response.json<ProductListEnvelope>().data)).not.toMatch(
      /PRIVATE_|minimum_price|98765|stock|company_id|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/i,
    );
  });
  it('IMG-01: foto produk terbit tampil otomatis; tanpa foto = null; hanya produk terbit, utuh, cache aman', async () => {
    // A 1x1 PNG; the product's uploaded photo is the approved public photo (Owner 2026-11-26).
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f50000000049454e44ae426082',
      'hex',
    );
    const sha = createHash('sha256').update(png).digest('hex');
    const attachment = randomUUID();
    await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,
        classification,uploaded_by,uploaded_at,created_by,updated_by)
      VALUES(${attachment},${fixture.company},${`db/product-image/${attachment}`},'bata.png','image/png',
        ${png.length},${sha},'PRODUCT_IMAGE',${fixture.actor.userId},now(),${fixture.actor.userId},${fixture.actor.userId})`.execute(
      fixture.db,
    );
    await sql`INSERT INTO attachment_contents(company_id,attachment_id,content,created_by)
      VALUES(${fixture.company},${attachment},${png},${fixture.actor.userId})`.execute(fixture.db);
    await sql`UPDATE products SET image_attachment_id=${attachment}::uuid,version_no=version_no+1
      WHERE id=${fixture.product.id}`.execute(fixture.db);
    try {
      const list = (await get('products')).json<{
        data: { slug: string; image_url: string | null }[];
      }>().data;
      const url = `https://${fixture.host}/produk/bata-demo/foto?v=${sha.slice(0, 16)}`;
      expect(Object.fromEntries(list.map((p) => [p.slug, p.image_url]))).toEqual({
        'bata-demo': url,
        'pasir-demo': null,
        'semen-demo': null,
      });
      expect(
        (await get('products/bata-demo')).json<{ data: { image_url: string } }>().data.image_url,
      ).toBe(url);
      const photo = await get(`products/bata-demo/image?v=${sha.slice(0, 16)}`);
      expect(photo.statusCode).toBe(200);
      expect(photo.headers['content-type']).toBe('image/png');
      expect(photo.headers['x-content-type-options']).toBe('nosniff');
      expect(photo.headers.etag).toBe(`"${sha}"`);
      expect(photo.rawPayload.equals(png)).toBe(true);
      expect(
        (await get('products/bata-demo/image', { 'if-none-match': `"${sha}"` })).statusCode,
      ).toBe(304);
      // No photo, unknown, hidden, or a bad cache key: a plain refusal without detail.
      for (const path of [
        'products/semen-demo/image',
        'products/tidak-ada/image',
        'products/belum-publik/image',
      ]) {
        const r = await get(path);
        expect(r.statusCode).toBe(404);
        expect(r.body).not.toMatch(/database|postgres|attachment/i);
      }
      expect((await get('products/bata-demo/image?v=<x>')).statusCode).toBeGreaterThanOrEqual(400);
      // Unpublished: the photo disappears with the product.
      await sql`UPDATE products SET public_enabled=false,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
        fixture.db,
      );
      expect((await get('products/bata-demo/image')).statusCode).toBe(404);
      await sql`UPDATE products SET public_enabled=true,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
        fixture.db,
      );
      // Bytes that no longer match the recorded digest are never served.
      await sql`UPDATE attachment_contents SET content=${Buffer.concat([png, Buffer.from([0])])}
        WHERE attachment_id=${attachment}::uuid`
        .execute(fixture.db)
        .catch(() => undefined);
      const tampered = await sql<{
        same: boolean;
      }>`SELECT content=${png} AS same FROM attachment_contents
        WHERE attachment_id=${attachment}::uuid`.execute(fixture.db);
      if (!tampered.rows[0]!.same)
        expect((await get('products/bata-demo/image')).statusCode).toBe(404);
    } finally {
      await sql`UPDATE products SET image_attachment_id=NULL,version_no=version_no+1
        WHERE id=${fixture.product.id}`.execute(fixture.db);
    }
  });
  it.each([
    'belum-publik',
    'sku-tersembunyi',
    'bukan-jual',
    'nonaktif',
    'tidak-ada',
    '%3Cscript%3E',
  ])('PUB-AC-003: slug tersembunyi/tidak sah %s menghasilkan 404 aman', async (slug) => {
    const response = await get('products/' + slug);
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toMatch(/PRIVATE_|minimum_price|database|postgres/);
  });
  it('PUB-AC-012: query/body context dan proxy palsu tidak memilih perusahaan lain', async () => {
    expect((await get('products?company_id=' + randomUUID())).statusCode).toBe(422);
    expect((await get('products', { 'x-company-id': randomUUID() })).statusCode).toBe(422);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/public/products',
          headers: { 'x-tbpsr-routed-host': fixture.host },
          remoteAddress: '192.0.2.1',
        })
      ).statusCode,
    ).toBe(404);
    expect((await get('products', { 'x-tbpsr-routed-host': 'unknown.localhost' })).statusCode).toBe(
      404,
    );
  });
  it('PUB-API-002: cursor bertanda tangan terikat pada filter dan tidak mengulang produk', async () => {
    const first = await get('products?page_size=1'),
      a = first.json<ProductListEnvelope>();
    expect(a.data).toHaveLength(1);
    expect(a.meta.next_cursor).toBeTruthy();
    const second = await get(
      'products?page_size=1&cursor=' + encodeURIComponent(a.meta.next_cursor),
    );
    expect(second.statusCode).toBe(200);
    expect(second.json<ProductListEnvelope>().data[0].slug).not.toBe(a.data[0].slug);
    expect(
      (await get('products?page_size=1&q=Bata&cursor=' + encodeURIComponent(a.meta.next_cursor)))
        .statusCode,
    ).toBe(422);
    expect(
      (await get('products?page_size=1&cursor=' + encodeURIComponent(a.meta.next_cursor + 'x')))
        .statusCode,
    ).toBe(422);
  });
  it.each([
    'sort=unsupported',
    'page_size=101',
    'q=' + encodeURIComponent('a'.repeat(101)),
    'branch=unknown',
    'q=%25',
  ])('PUB-API-002: batas dan pencarian literal %s', async (query) => {
    const response = await get('products?' + query);
    expect(response.statusCode).toBe(query === 'q=%25' ? 200 : 422);
    if (query === 'q=%25') expect(response.json<ProductListEnvelope>().data).toEqual([]);
  });
  it('PUB-API-004/005: kategori dan alamat publik tanpa catatan privat', async () => {
    expect((await get('categories')).json<{ data: unknown[] }>().data).toHaveLength(1);
    const response = await get('branches');
    expect(response.statusCode).toBe(200);
    expect(response.json<{ data: unknown[] }>().data).toHaveLength(1);
    expect(response.body).not.toContain('PRIVATE_ADDRESS');
  });
  it('PUB-AC-007/008: mode tersembunyi atau SHOW_PRICE belum terintegrasi tidak membocorkan nominal', async () => {
    for (const mode of ['HIDDEN', 'SHOW_PRICE', 'CONTACT_FOR_PRICE']) {
      await sql`UPDATE company_settings SET value_json=${JSON.stringify({ mode, amount: '123456789.00' })}::jsonb,version_no=version_no+1 WHERE id=${fixture.pricePolicyId}`.execute(
        fixture.db,
      );
      const response = await get('products/bata-demo');
      expect(response.statusCode).toBe(200);
      expect(response.json<ProductEnvelope>().data.price).toEqual({
        mode: mode === 'HIDDEN' ? 'HIDDEN' : 'CONTACT_FOR_PRICE',
      });
      expect(response.body).not.toMatch(/amount|currency|123456789|minimum_price/);
    }
  });
  it('PUB-AC-013: hostname revoked tidak dibangkitkan oleh cache resolver', async () => {
    expect((await get('site')).statusCode).toBe(200);
    await sql`UPDATE company_hostnames SET active=false,verification_status='REVOKED',version_no=version_no+1 WHERE id=${fixture.hostnameId}`.execute(
      fixture.db,
    );
    expect((await get('site')).statusCode).toBe(404);
    await sql`UPDATE company_hostnames SET active=true,verification_status='VERIFIED',version_no=version_no+1 WHERE id=${fixture.hostnameId}`.execute(
      fixture.db,
    );
  });
  it('PUB-AC-003/013: unpublish langsung menghilangkan detail, list dan kategori', async () => {
    await sql`UPDATE products SET public_enabled=false,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
      fixture.db,
    );
    expect((await get('products/bata-demo')).statusCode).toBe(404);
    expect((await get('products')).json<ProductListEnvelope>().data).toHaveLength(2);
    await sql`UPDATE products SET public_enabled=true,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
      fixture.db,
    );
  });
  it('PUB-AC-005: canonical public content berubah pada pembacaan berikutnya', async () => {
    await sql`UPDATE products SET public_description='Bata demo untuk contoh kebutuhan bangunan.',version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
      fixture.db,
    );
    expect((await get('products/bata-demo')).json<ProductEnvelope>().data.description).toBe(
      'Bata demo untuk contoh kebutuhan bangunan.',
    );
  });
  it('PUB-AC-003: URL yang sudah ditetapkan tidak dapat ditautkan diam-diam', async () => {
    await expect(
      sql`UPDATE products SET public_slug='diganti',version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
        fixture.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
  it.each([360, 820, 1280])(
    'PUB-AC-001/007/009/014/015: browser→Next→API→PostgreSQL pada %d px',
    async (width) => {
      const counts = await fixture.counts();
      const context = await browser!.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      try {
        const response = await page.goto(origin + '/');
        expect(response?.status()).toBe(200);
        mkdirSync(resolve(output!, 'browser'), { recursive: true });
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        await page.screenshot({
          path: resolve(output!, 'browser', `public-home-${width}.png`),
          fullPage: true,
        });
        await page.getByRole('link', { name: 'Lihat katalog produk' }).click();
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        await page.screenshot({
          path: resolve(output!, 'browser', `public-catalog-${width}.png`),
          fullPage: true,
        });
        await page.getByLabel('Cari produk').fill('Bata');
        await page.getByRole('button', { name: 'Cari', exact: true }).click();
        await page.getByRole('link', { name: 'Bata Demo', exact: true }).click();
        await expect.poll(() => page.url()).toBe(origin + '/produk/bata-demo');
        await expect
          .poll(() =>
            page.getByRole('heading', { name: 'Bata Demo', exact: true, level: 1 }).count(),
          )
          .toBe(1);
        expect(await page.locator('body').innerText()).toContain(
          'Bata demo untuk contoh kebutuhan bangunan.',
        );
        const link = page.getByRole('link', { name: /Tanyakan melalui WhatsApp/ }),
          href = await link.getAttribute('href');
        expect(href).toMatch(/^https:\/\/wa\.me\/6285642105222\?text=/);
        expect(decodeURIComponent(href!)).toContain(
          'Bata Demo dari https://review-public.localhost/produk/bata-demo',
        );
        expect(await page.locator('body').innerText()).not.toMatch(
          /PRIVATE_|minimum_price|123456789|98765/,
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        mkdirSync(resolve(output!, 'browser'), { recursive: true });
        await page.screenshot({
          path: resolve(output!, 'browser', `public-detail-${width}.png`),
          fullPage: true,
        });
        for (const route of ['/tentang', '/lokasi', '/kontak']) {
          expect((await page.goto(origin + route))?.status()).toBe(200);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await page.screenshot({
            path: resolve(output!, 'browser', `public-${route.slice(1)}-${width}.png`),
            fullPage: true,
          });
        }
        expect((await page.goto(origin + '/produk/belum-publik'))?.status()).toBe(404);
        expect(await fixture.counts()).toEqual(counts);
      } finally {
        await context.close();
      }
    },
    60000,
  );
  it('PUB-AC-016 metadata browser memakai judul/deskripsi terbit dan canonical unik', async () => {
    const page = await browser!.newPage(),
      counts = await fixture.counts();
    try {
      const titles = new Set<string>();
      for (const route of ['/', '/produk', '/tentang', '/lokasi', '/kontak', '/produk/bata-demo']) {
        expect((await page.goto(origin + route))?.status()).toBe(200);
        const canonical =
          route === '/' ? `https://${fixture.host}/` : `https://${fixture.host}${route}`;
        await expect
          .poll(() => page.locator('link[rel="canonical"]').getAttribute('href'))
          .toBe(canonical);
        const title = await page.title();
        expect(title.length).toBeGreaterThan(0);
        titles.add(title);
        expect(await page.locator('meta[name="description"]').getAttribute('content')).toBeTruthy();
        expect(await page.locator('meta[name="robots"]').getAttribute('content')).toMatch(
          /noindex.*nofollow/,
        );
        if (route === '/') {
          expect(title).toBe('TB Putra SR - Judul demo Data contoh');
          expect(await page.locator('meta[name="description"]').getAttribute('content')).toBe(
            'Informasi demo sintetis untuk meninjau katalog dan tampilan toko.',
          );
        }
      }
      expect(titles.size).toBe(6);
      expect(await fixture.counts()).toEqual(counts);
    } finally {
      await page.close();
    }
  }, 60000);
  it('PUB-AC-016 sitemap XML hanya halaman/produk terbit, no-store dan tanpa data privat', async () => {
    const page = await browser!.newPage(),
      counts = await fixture.counts();
    try {
      const response = await page.goto(origin + '/sitemap.xml');
      expect(response?.status()).toBe(200);
      expect(response?.headers()['cache-control']).toContain('no-store');
      const xml = await response!.text();
      const urls = await page.evaluate((value) => {
        const document = new DOMParser().parseFromString(value, 'application/xml');
        if (document.querySelector('parsererror')) throw new Error('XML tidak sah');
        return [...document.querySelectorAll('loc')].map((element) => element.textContent);
      }, xml);
      expect(urls.sort()).toEqual(
        [
          '',
          'produk',
          'tentang',
          'lokasi',
          'kontak',
          'produk/bata-demo',
          'produk/semen-demo',
          'produk/pasir-demo',
        ]
          .map((path) => `https://${fixture.host}/${path}`)
          .sort(),
      );
      expect(xml).not.toMatch(
        /PRIVATE_|minimum_price|company_id|98765|123456789|belum-publik|sku-tersembunyi|nonaktif|bukan-jual/,
      );
      const robots = await page.goto(origin + '/robots.txt');
      expect(robots?.headers()['cache-control']).toContain('no-store');
      expect(await robots!.text()).toBe(
        `User-agent: *\nDisallow: /\nSitemap: https://${fixture.host}/sitemap.xml\n`,
      );
      expect(await fixture.counts()).toEqual(counts);
    } finally {
      await page.close();
    }
  });
  it('PUB-AC-016 pagination sitemap nyata melewati 100 produk tanpa hilang atau duplikat', async () => {
    const ids: string[] = [],
      slugs: string[] = [];
    const page = await browser!.newPage();
    try {
      for (let index = 0; index < 101; index++) {
        const slug = 'sitemap-demo-' + String(index).padStart(3, '0');
        ids.push(await fixture.createPublicProduct(slug, 'Produk sitemap Data contoh ' + index));
        slugs.push(slug);
      }
      const counts = await fixture.counts();
      const response = await page.goto(origin + '/sitemap.xml');
      expect(response?.status()).toBe(200);
      const xml = await response!.text();
      const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
      expect(urls).toHaveLength(109);
      expect(new Set(urls).size).toBe(109);
      for (const slug of slugs) expect(urls).toContain(`https://${fixture.host}/produk/${slug}`);
      expect(await fixture.counts()).toEqual(counts);
    } finally {
      if (ids.length)
        await sql`UPDATE products SET active=false,version_no=version_no+1 WHERE company_id=${fixture.company} AND id IN (${sql.join(ids.map((id) => sql`${id}`))})`.execute(
          fixture.db,
        );
      await page.close();
    }
  }, 60000);
  it('PUB-AC-003/013/016 penarikan produk segera menghilangkan URL sitemap tanpa cache lama', async () => {
    const page = await browser!.newPage();
    try {
      const before = await page.goto(origin + '/sitemap.xml');
      expect(await before!.text()).toContain('/produk/bata-demo');
      await sql`UPDATE products SET public_enabled=false,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
        fixture.db,
      );
      const after = await page.goto(origin + '/sitemap.xml');
      expect(after?.status()).toBe(200);
      expect(await after!.text()).not.toContain('/produk/bata-demo');
    } finally {
      await sql`UPDATE products SET public_enabled=true,version_no=version_no+1 WHERE id=${fixture.product.id}`.execute(
        fixture.db,
      );
      await page.close();
    }
  });
  it('PUB-AC-003/016 SKU terakhir nonaktif menghilangkan produk dari sitemap', async () => {
    const page = await browser!.newPage();
    await sql`UPDATE product_skus SET active=false,version_no=version_no+1 WHERE id=${fixture.sku.id}`.execute(
      fixture.db,
    );
    try {
      const response = await page.goto(origin + '/sitemap.xml');
      expect(response?.status()).toBe(200);
      expect(await response!.text()).not.toContain('/produk/bata-demo');
    } finally {
      await sql`UPDATE product_skus SET active=true,version_no=version_no+1 WHERE id=${fixture.sku.id}`.execute(
        fixture.db,
      );
      await page.close();
    }
  });
  it('PUB-AC-013/016 kegagalan API tidak membocorkan galat atau sitemap lama', async () => {
    const page = await browser!.newPage();
    const mock = vi
      .spyOn(app.get(PublicCatalogService), 'site')
      .mockRejectedValueOnce(new Error('PRIVATE_FAILURE_CANARY'));
    try {
      const response = await page.goto(origin + '/sitemap.xml');
      expect(response?.status()).toBe(404);
      expect(response?.headers()['cache-control']).toContain('no-store');
      expect(await response!.text()).toBe('');
    } finally {
      mock.mockRestore();
      await page.close();
    }
  });
  it('PUB-AC-013/016 unknown/revoked hostname tidak mengeluarkan sitemap atau canonical lewat robots', async () => {
    const page = await browser!.newPage();
    try {
      expect(
        (
          await page.goto(origin.replace(fixture.host, 'unknown.localhost') + '/sitemap.xml')
        )?.status(),
      ).toBe(404);
      await sql`UPDATE company_hostnames SET verification_status='REVOKED',version_no=version_no+1 WHERE id=${fixture.hostnameId}`.execute(
        fixture.db,
      );
      expect((await page.goto(origin + '/sitemap.xml'))?.status()).toBe(404);
      const robots = await page.goto(origin + '/robots.txt');
      expect(await robots!.text()).toBe('User-agent: *\nDisallow: /\n');
    } finally {
      await sql`UPDATE company_hostnames SET verification_status='VERIFIED',version_no=version_no+1 WHERE id=${fixture.hostnameId}`.execute(
        fixture.db,
      );
      await page.close();
    }
  });
  it('PUB-ADM-004/PUB-AC-016 command unpublish menutup sitemap; republish memulihkan canonical', async () => {
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${fixture.company},${fixture.role},id,'ALLOW',${fixture.actor.userId} FROM permissions WHERE code IN ('public.site.read','public.site.publish') ON CONFLICT DO NOTHING`.execute(
      fixture.db,
    );
    const service = app.get(SitePublicationService);
    const state = await service.read(fixture.actor);
    const candidate = Object.fromEntries(
      state.settings
        .filter((row) => row.valid && row.key !== 'public_site.publication')
        .map((row) => [row.key.slice('public_site.'.length), row.value]),
    );
    const versions = (current: typeof state) =>
      Object.fromEntries(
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
        ].map((key) => [
          'public_site.' + key,
          current.settings.find((row) => row.key === 'public_site.' + key)?.version_no ?? 0,
        ]),
      );
    const page = await browser!.newPage();
    try {
      await service.command(
        fixture.actor,
        randomUUID(),
        state.publication.version_no,
        versions(state),
        false,
      );
      const closed = await page.goto(origin + '/sitemap.xml');
      expect(closed?.status()).toBe(404);
      expect(closed?.headers()['cache-control']).toContain('no-store');
      expect(await closed!.text()).not.toContain(fixture.host);
      const robots = await page.goto(origin + '/robots.txt');
      expect(await robots!.text()).toBe('User-agent: *\nDisallow: /\n');
      const next = await service.read(fixture.actor);
      await service.command(
        fixture.actor,
        randomUUID(),
        next.publication.version_no,
        versions(next),
        true,
        candidate,
      );
      const opened = await page.goto(origin + '/sitemap.xml');
      expect(opened?.status()).toBe(200);
      expect(await opened!.text()).toContain('/produk/bata-demo');
    } finally {
      await page.close();
    }
  });
  it('PUB-AC-013: site tidak aktif menghasilkan 404 dari browser dan API', async () => {
    await sql`UPDATE company_settings SET value_json='{"enabled":false,"published_at":null}'::jsonb,version_no=version_no+1 WHERE company_id=${fixture.company} AND setting_key='public_site.publication' AND active AND effective_to IS NULL`.execute(
      fixture.db,
    );
    expect((await get('site')).statusCode).toBe(404);
    const page = await browser!.newPage();
    try {
      expect((await page.goto(origin + '/'))?.status()).toBe(404);
    } finally {
      await page.close();
    }
  });
});
