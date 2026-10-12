import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect, type Request } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import type { salesReadFixture } from './sales-read.fixture.js';
import { verifyAdminTheme } from './admin-theme-browser.js';

export async function salesReadBrowser(f: Awaited<ReturnType<typeof salesReadFixture>>) {
  const output = process.env.LOCAL_REVIEW_PUBLIC_OUTPUT;
  if (!output || !resolve(output).startsWith(resolve(process.cwd(), '.local/local-review')))
    throw new Error('Bukti browser wajib terisolasi');
  for (const directory of [process.cwd(), resolve('apps/operations-web')])
    if (
      readdirSync(directory).some((name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example')
    )
      throw new Error('Konfigurasi noncontoh terdeteksi; browser sintetis diblokir.');
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  // Each synthetic company gets a distinct trusted hostname; preserve the global constraint.
  // Chromium resolves .localhost to loopback without changing OS hosts or network settings.
  const host = 'sales-review-' + crypto.randomUUID() + '.localhost',
    origin = `http://${host}:${port}`,
    password = 'Data-contoh-' + crypto.randomUUID();
  const config = f.config;
  const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
  await sql`UPDATE users SET password_hash=${hash},version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.actor.userId}`.execute(
    f.db,
  );
  await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
    VALUES(${crypto.randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
    f.db,
  );
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value &&
      /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata)$/i.test(
        key,
      )
    )
      clean[key] = value;
  let api: ChildProcess | undefined, web: ChildProcess | undefined;
  const stop = async (child: ChildProcess | undefined) => {
    if (!child || child.exitCode !== null) return;
    const ended = once(child, 'exit');
    child.kill();
    await Promise.race([
      ended,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Proses browser uji gagal berhenti')), 5000),
      ),
    ]);
  };
  const browser = await chromium.launch({ headless: true });
  try {
    api = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "const { bootstrap }=await import('./apps/api/dist/main.js'); const app=await bootstrap(); await app.listen(0,'127.0.0.1'); process.send({port:app.getHttpAdapter().getInstance().server.address().port});",
      ],
      {
        cwd: process.cwd(),
        env: {
          ...clean,
          NODE_ENV: 'test',
          APP_ENV: 'test',
          DATABASE_URL: process.env.PRICING_TEST_DATABASE_URL,
          API_ALLOWED_ORIGINS: origin,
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
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    api.stdout?.resume();
    api.stderr?.resume();
    // Never log subprocess configuration, bearer tokens, cookies or test credentials.
    const apiPort = await new Promise<number>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('API browser uji tidak siap')), 30000);
      api!.once('message', (message) => {
        clearTimeout(timer);
        const p = (message as { port: number }).port;
        if (!Number.isInteger(p)) reject(new Error('Port API uji tidak sah'));
        else done(p);
      });
      api!.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('API browser uji berhenti sebelum siap'));
      });
    });
    web = spawn(
      process.execPath,
      [
        'apps/operations-web/node_modules/next/dist/bin/next',
        'start',
        'apps/operations-web',
        '--hostname',
        '127.0.0.1',
        '--port',
        String(port),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...clean,
          NODE_ENV: 'production',
          INTERNAL_API_BASE: `http://127.0.0.1:${apiPort}`,
          OPERATIONS_API_AUTH_MODE: 'DIRECT',
          NEXT_TELEMETRY_DISABLED: '1',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    web.stdout?.resume();
    web.stderr?.resume();
    const deadline = Date.now() + 30000;
    while (true) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/login`, {
          signal: AbortSignal.timeout(1000),
        });
        if (r.ok) break;
      } catch {
        /* readiness */
      }
      if (web.exitCode !== null || Date.now() > deadline)
        throw new Error('Operations browser uji tidak siap');
      await new Promise((done) => setTimeout(done, 150));
    }
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      storageState: {
        cookies: [],
        origins: [{ origin, localStorage: [{ name: 'tbpsr-theme-v1', value: 'dark' }] }],
      },
    });
    const page = await context.newPage();
    await page.goto(origin + '/login');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.locator('#username').fill(f.actor.userId);
    await page.locator('#password').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/select-context$/, { timeout: 20000 });
    await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
    await expect(page).toHaveURL(origin + '/');
    await expect(page.getByRole('link', { name: 'Penjualan', exact: true })).toBeVisible();
    await page.locator('#theme-select').selectOption('light');
    // Selesaikan login dan pemilihan konteks sebelum patokan baca. Navigasi SPA
    // tidak memulai pemulihan sesi baru yang menulis audit/idempotency keamanan.
    const before = await f.counts();
    const initialListResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/sales-orders') &&
        response.request().method() === 'GET',
    );
    await page.getByRole('link', { name: 'Penjualan', exact: true }).click();
    const initialList = (await (await initialListResponse).json()) as {
      data: { items: Array<{ id: string; order_at: string }> };
    };
    const canonicalListTime = initialList.data.items.find((row) => row.id === f.first)!.order_at;
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    await page.getByLabel('Cari nomor, pelanggan atau cabang').fill('DEMO-SO-001');
    await page.getByRole('button', { name: 'Cari', exact: true }).click();
    await expect(page.getByRole('link', { name: 'DEMO-SO-002', exact: true })).toHaveCount(0);
    await page.getByLabel('Status', { exact: true }).selectOption('DRAFT');
    await page.getByRole('button', { name: 'Cari', exact: true }).click();
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('DRAFT');
    await expect(
      page
        .getByRole('row')
        .filter({ has: page.getByRole('link', { name: 'DEMO-SO-001', exact: true }) })
        .locator('time'),
    ).toHaveAttribute('datetime', canonicalListTime);
    await page.locator('#language-select').selectOption('en-US');
    await expect(page.getByRole('heading', { name: 'Sales drafts', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sales', exact: true })).toBeVisible();
    await expect(page.getByLabel('Find document, customer or branch')).toHaveValue('DEMO-SO-001');
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('DRAFT');
    await expect(page.getByRole('option', { name: 'Draft', exact: true })).toHaveAttribute(
      'value',
      'DRAFT',
    );
    await expect(page.getByRole('table', { name: 'Sales list', exact: true })).toContainText(
      'IDR 10.00',
    );
    const expectedListTime = await page.evaluate(
      (value) =>
        new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short' }).format(
          new Date(value),
        ),
      canonicalListTime,
    );
    const listTime = page
      .getByRole('row')
      .filter({ has: page.getByRole('link', { name: 'DEMO-SO-001', exact: true }) })
      .locator('time');
    await expect(listTime).toHaveAttribute('datetime', canonicalListTime);
    await expect(listTime).toHaveText(expectedListTime);
    await page.getByLabel('Find document, customer or branch').fill('TIDAK_ADA_DATA_CONTOH');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(
      page.getByText('No matching documents in your scope.', { exact: true }),
    ).toBeVisible();
    await page.getByLabel('Find document, customer or branch').fill('DEMO-SO-001');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.locator('#language-select').selectOption('id-ID');
    await expect(page.getByRole('table', { name: 'Daftar penjualan', exact: true })).toContainText(
      'IDR 10,00',
    );
    await page.getByLabel('Filter cabang', { exact: true }).selectOption(f.branch);
    await page.getByLabel('Filter pelanggan', { exact: true }).selectOption(f.customer.id);
    await page.getByLabel('Mulai tanggal/waktu (UTC)', { exact: true }).fill('2026-10-12T03:04');
    await page.getByLabel('Sampai tanggal/waktu (UTC)', { exact: true }).fill('2026-10-12T03:04');
    const filteredRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith('/sales-orders'),
    );
    await page.getByRole('button', { name: 'Cari', exact: true }).click();
    const params = new URL((await filteredRequest).url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page_size: '25',
      search: 'DEMO-SO-001',
      status: 'DRAFT',
      branch_id: f.branch,
      customer_id: f.customer.id,
      from: '2026-10-12T03:04:00.000Z',
      to: '2026-10-12T03:04:00.000Z',
    });
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    let listRequests = 0;
    await page.setViewportSize({ width: 360, height: 900 });
    const countRequest = (request: Request) => {
      if (new URL(request.url()).pathname.endsWith('/sales-orders')) listRequests++;
    };
    page.on('request', countRequest);
    await page.getByLabel('Sampai tanggal/waktu (UTC)', { exact: true }).fill('2026-10-11T00:00');
    await page.getByRole('button', { name: 'Cari', exact: true }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Tanggal akhir harus sama atau sesudah tanggal awal',
    );
    await expect(page.getByLabel('Sampai tanggal/waktu (UTC)', { exact: true })).toHaveValue(
      '2026-10-11T00:00',
    );
    expect(listRequests).toBe(0);
    page.off('request', countRequest);
    await page.getByLabel('Sampai tanggal/waktu (UTC)', { exact: true }).fill('2026-10-12T03:04');
    await page.getByRole('button', { name: 'Cari', exact: true }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
    const listRoute = '**/api/v1/sales-orders?*';
    let release: () => void = () => {};
    const pause = new Promise<void>((done) => {
      release = done;
    });
    await page.route(listRoute, async (route) => {
      await pause;
      await route.fulfill({
        status: 503,
        json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Data contoh' } },
      });
    });
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByText('Memuat dokumen...', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toHaveCount(0);
    release();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Data belum berhasil dimuat',
    );
    await expect(page.getByLabel('Filter cabang', { exact: true })).toHaveValue(f.branch);
    await expect(page.getByLabel('Filter pelanggan', { exact: true })).toHaveValue(f.customer.id);
    await page.unroute(listRoute);
    await page.route(listRoute, (route) => route.abort('internetdisconnected'));
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText('Koneksi terputus');
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toHaveCount(0);
    await page.unroute(listRoute);
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    for (const language of [
      {
        locale: 'id-ID',
        cards: 'Kartu dokumen penjualan',
        table: 'Daftar penjualan',
        total: 'IDR 10,00',
        status: 'Draf',
        suffix: '',
      },
      {
        locale: 'en-US',
        cards: 'Sales document cards',
        table: 'Sales list',
        total: 'IDR 10.00',
        status: 'Draft',
        suffix: '-en',
      },
    ]) {
      await page.locator('#language-select').selectOption(language.locale);
      for (const width of [360, 767, 768, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const cards = page.getByRole('list', { name: language.cards, exact: true });
        const table = page.getByRole('table', { name: language.table, exact: true });
        if (width < 768) {
          await expect(cards).toBeVisible();
          await expect(table).toHaveCount(0);
          await expect(cards).toContainText('Pelanggan Sales Data contoh');
          await expect(cards).toContainText('Cabang Sales Data contoh');
          await expect(cards).toContainText(language.total);
          await expect(cards).toContainText(language.status);
          await expect(cards.locator('time')).toHaveAttribute('datetime', canonicalListTime);
          await expect(cards.locator('time')).toHaveAttribute('title', canonicalListTime);
        } else {
          await expect(table).toBeVisible();
          await expect(cards).toHaveCount(0);
        }
        const open = page.getByRole('link', { name: 'DEMO-SO-001', exact: true });
        await expect(open).toHaveCount(1);
        await open.focus();
        expect(await open.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        mkdirSync(resolve(output, 'screenshots'), { recursive: true });
        if ([360, 820, 1280].includes(width))
          await page.screenshot({
            path: resolve(
              output,
              'screenshots',
              'sales-filters' + language.suffix + '-' + width + '.png',
            ),
            fullPage: true,
          });
      }
    }
    await page.locator('#language-select').selectOption('id-ID');
    await page.getByRole('button', { name: 'Hapus filter', exact: true }).click();
    for (const label of [
      'Cari nomor, pelanggan atau cabang',
      'Status',
      'Filter cabang',
      'Filter pelanggan',
      'Mulai tanggal/waktu (UTC)',
      'Sampai tanggal/waktu (UTC)',
    ])
      await expect(page.getByLabel(label, { exact: true })).toHaveValue('');
    await expect(page.getByRole('link', { name: 'DEMO-SO-002', exact: true })).toBeVisible();
    // Cache dapat memenuhi reset; reload eksplisit membuktikan query API kosong.
    const resetRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname.endsWith('/sales-orders'),
    );
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    expect(Object.fromEntries(new URL((await resetRequest).url()).searchParams)).toEqual({
      page_size: '25',
    });
    await expect(page.getByRole('link', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    const detailResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith('/sales-orders/' + f.first) &&
        response.request().method() === 'GET',
    );
    await page.getByRole('link', { name: 'DEMO-SO-001', exact: true }).click();
    const canonical = (await (await detailResponse).json()) as {
      data: {
        id: string;
        order_at: string;
        grand_total: string;
        status: string;
        items: Array<{ qty: string; selling_price: string }>;
      };
    };
    expect(canonical.data).toMatchObject({ id: f.first, status: 'DRAFT', grand_total: '10.00' });
    expect(canonical.data.items[0]).toMatchObject({ qty: '1.0000', selling_price: '10.00' });
    await expect(page.getByRole('heading', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    await expect(page.getByText('Total tersimpan: IDR 10,00', { exact: true })).toBeVisible();
    const detailRoute = '**/api/v1/sales-orders/' + f.first;
    await page.route(detailRoute, (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Data contoh' } },
      }),
    );
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Data belum berhasil dimuat',
    );
    await expect(page.getByRole('heading', { name: 'DEMO-SO-001', exact: true })).toHaveCount(0);
    await expect(page.getByText('Total tersimpan: IDR 10,00', { exact: true })).toHaveCount(0);
    await page.unroute(detailRoute);
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'DEMO-SO-001', exact: true })).toBeVisible();
    const route = new URL(page.url()).pathname;
    for (const translation of [
      {
        locale: 'id-ID',
        title: 'Draf penjualan',
        total: 'Total tersimpan: IDR 10,00',
        quantity: '1,0000 PCS',
        region: 'Rincian baris penjualan',
        cards: 'Kartu baris penjualan',
        table: 'Baris penjualan',
        suffix: '',
      },
      {
        locale: 'en-US',
        title: 'Sales drafts',
        total: 'Stored total: IDR 10.00',
        quantity: '1.0000 PCS',
        region: 'Sale line details',
        cards: 'Sale line cards',
        table: 'Sale lines',
        suffix: '-en',
      },
    ]) {
      await page.locator('#language-select').selectOption(translation.locale);
      await expect(
        page.getByRole('heading', { name: translation.title, exact: true }),
      ).toBeVisible();
      await expect(page.getByText(translation.total, { exact: true })).toBeVisible();
      await expect(
        page.getByText(translation.quantity, { exact: true }).filter({ visible: true }),
      ).toBeVisible();
      await expect(page.locator('time')).toHaveAttribute('datetime', canonical.data.order_at);
      await expect(page.locator('time')).toHaveAttribute('title', canonical.data.order_at);
      const formattedTime = await page.evaluate(
        ({ locale, value }) =>
          new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(
            new Date(value),
          ),
        { locale: translation.locale, value: canonical.data.order_at },
      );
      await expect(page.locator('time')).toHaveText(formattedTime);
      expect(new URL(page.url()).pathname).toBe(route);
      expect(await page.locator('body').innerText()).not.toMatch(
        /9[.,]99|minimum_price|cost_snapshot/,
      );
      for (const width of [360, 767, 768, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const cards = page.getByRole('list', { name: translation.cards, exact: true });
        const table = page.getByRole('table', { name: translation.table, exact: true });
        if (width < 768) {
          await expect(cards).toBeVisible();
          await expect(table).toHaveCount(0);
          await expect(cards).toContainText('Pricing test product / PRICE-SKU');
          await expect(cards).toContainText('Lokasi Data contoh');
          await expect(cards).toContainText(translation.quantity);
          await expect(cards).toContainText(
            translation.locale === 'id-ID' ? 'Harga tersimpan' : 'Stored price',
          );
          await expect(cards).toContainText(
            translation.locale === 'id-ID' ? 'Total baris' : 'Line total',
          );
        } else {
          await expect(table).toBeVisible();
          await expect(cards).toHaveCount(0);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const region = page.getByRole('region', { name: translation.region });
        await region.focus();
        expect(await region.evaluate((element) => element === document.activeElement)).toBe(true);
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        mkdirSync(resolve(output, 'screenshots'), { recursive: true });
        if ([360, 820, 1280].includes(width))
          await page.screenshot({
            path: resolve(
              output,
              'screenshots',
              'sales-detail' + translation.suffix + '-' + width + '.png',
            ),
            fullPage: true,
          });
      }
    }
    await page.locator('#language-select').selectOption('id-ID');
    await expect(page.getByRole('link', { name: 'Penjualan', exact: true })).toBeVisible();
    expect(await f.counts()).toEqual(before);
    const customerReadAudits = async () =>
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM audit_logs WHERE company_id=${f.company} AND actor_user_id=${f.actor.userId} AND action='master.customer.read' AND entity_type='customer_list' AND entity_id=${f.company}`.execute(
          f.db,
        )
      ).rows[0]!.n;
    const readAuditsBefore = await customerReadAudits();
    await verifyAdminTheme(page, output, 'DEMO-SO-001', canonical.data.order_at, f.counts);
    // GET pelanggan memang mencatat satu audit baca metadata aman. Pilihan tema
    // diuji tanpa write pada setiap halaman; invariant Sales di atas tetap ketat.
    expect(await customerReadAudits()).toBe((BigInt(readAuditsBefore) + 1n).toString());
    expect(await f.counts()).toEqual(
      before.map((row) =>
        row.table === 'audit_logs' ? { ...row, count: (BigInt(row.count) + 1n).toString() } : row,
      ),
    );
    await page.setViewportSize({ width: 360, height: 900 });
    await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN(SELECT id FROM permissions WHERE code='sales.order.read')`.execute(
      f.db,
    );
    try {
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(page.getByRole('heading', { name: 'DEMO-SO-001', exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Penjualan', exact: true })).toHaveCount(0);
    } finally {
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='sales.order.read' ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
    }
    await page.close();
  } finally {
    await browser.close();
    await stop(web);
    await stop(api);
  }
}
