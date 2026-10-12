import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import type { publicFixture } from './public.fixture.js';

export async function publicationBrowser(
  f: Awaited<ReturnType<typeof publicFixture>>,
  productId: string,
  skuId: string,
  slug: string,
) {
  const output = process.env.LOCAL_REVIEW_PUBLIC_OUTPUT;
  if (!output || !resolve(output).startsWith(resolve(process.cwd(), '.local/local-review')))
    throw new Error('Bukti browser wajib terisolasi');
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  // localhost is an OS loopback address; no hosts, firewall or public binding changes.
  const host = 'localhost',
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
        const r = await fetch(origin + '/login', { signal: AbortSignal.timeout(1000) });
        if (r.ok) break;
      } catch {
        /* readiness */
      }
      if (web.exitCode !== null || Date.now() > deadline)
        throw new Error('Operations browser uji tidak siap');
      await new Promise((done) => setTimeout(done, 150));
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(origin + '/login');
    await page.locator('#username').fill(f.actor.userId);
    await page.locator('#password').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/select-context$/, { timeout: 20000 });
    await page.goto(origin + '/admin/publication/products');
    await page.locator('#publication-product').selectOption(productId);
    await expect(page.locator('#publication-slug')).toBeVisible();
    await page.locator('#publication-slug').fill(slug);
    await page.locator('#publication-name').fill('Produk demo dari admin');
    const publish = page.getByRole('button', { name: 'Terbitkan produk', exact: true });
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: 'Tampilkan varian', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Sembunyikan varian', exact: true }),
    ).toBeVisible();
    await expect(page.locator('#publication-slug')).toHaveValue(slug);
    await page.getByRole('button', { name: 'Buat pratinjau', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Pratinjau — belum disimpan' })).toBeVisible();
    await expect(publish).toBeEnabled();
    await page.locator('#publication-name').fill('Produk demo perubahan');
    await expect(publish).toBeDisabled();
    let unlock!: () => void, ready!: () => void;
    const held = new Promise<void>((done) => {
        unlock = done;
      }),
      locked = new Promise<void>((done) => {
        ready = done;
      });
    const blocker = f.db.transaction().execute(async (trx) => {
      await sql`LOCK TABLE products IN ACCESS EXCLUSIVE MODE`.execute(trx);
      ready();
      await held;
    });
    await locked;
    try {
      await page.getByRole('button', { name: 'Buat pratinjau', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Buat pratinjau', exact: true }),
      ).toBeDisabled();
      await page.locator('#publication-name').fill('Produk demo setelah preview tertunda');
    } finally {
      unlock();
      await blocker;
    }
    await expect(page.getByRole('button', { name: 'Buat pratinjau', exact: true })).toBeEnabled();
    await expect(publish).toBeDisabled();
    await page.locator('#publication-name').fill('Produk demo perubahan');
    await page.getByRole('button', { name: 'Buat pratinjau', exact: true }).click();
    await expect(publish).toBeEnabled();
    const counts = await f.counts();
    await publish.click();
    await expect(page.getByText('Sudah diterbitkan', { exact: false })).toBeVisible();
    const actual = await sql<{
      public_enabled: boolean;
      public_name: string;
    }>`SELECT public_enabled,public_name FROM products WHERE id=${productId}`.execute(f.db);
    expect(actual.rows[0]).toEqual({ public_enabled: true, public_name: 'Produk demo perubahan' });
    mkdirSync(resolve(output, 'screenshots'), { recursive: true });
    await page.screenshot({
      path: resolve(output, 'screenshots', 'admin-publication-1280.png'),
      fullPage: true,
    });
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
    await page.getByRole('button', { name: 'Sembunyikan varian', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Tampilkan varian', exact: true })).toBeVisible();
    const sku = await sql<{
      public_enabled: boolean;
    }>`SELECT public_enabled FROM product_skus WHERE id=${skuId}`.execute(f.db);
    expect(sku.rows[0]?.public_enabled).toBe(false);
    await page.getByRole('button', { name: 'Tarik dari katalog', exact: true }).click();
    await expect(page.getByText('Belum tampil di katalog', { exact: false })).toBeVisible();
    const after = await f.counts();
    for (const table of ['inventory_ledger', 'stock_reservations', 'customers'])
      expect(after.find((r) => r.table_name === table)).toEqual(
        counts.find((r) => r.table_name === table),
      );
    await page.goto(origin + '/admin/publication/branches');
    await page.locator('#publication-branch').selectOption(f.branch);
    await expect(page.locator('#branch-map')).toHaveValue(
      'https://maps.app.goo.gl/z5AEZZBR24Wjz6nh9?g_st=ac',
    );
    const publishBranch = page.getByRole('button', { name: 'Terbitkan cabang', exact: true });
    await expect(publishBranch).toBeDisabled();
    await page.getByRole('button', { name: 'Pratinjau cabang', exact: true }).click();
    await expect(publishBranch).toBeEnabled();
    await page.locator('#branch-whatsapp').fill('6281111111111');
    await expect(publishBranch).toBeDisabled();
    await page.locator('#branch-whatsapp').fill('6285642105222');
    await page.getByRole('button', { name: 'Pratinjau cabang', exact: true }).click();
    await expect(publishBranch).toBeEnabled();
    // Simulate another permitted edit in the disposable fixture, then test the real browser conflict.
    await sql`UPDATE branches SET version_no=version_no+1 WHERE id=${f.branch}`.execute(f.db);
    await publishBranch.click();
    await expect(page.locator('.notice-error[role="alert"]')).toContainText('Data berubah');
    await expect(publishBranch).toBeDisabled();
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.locator('.notice-error[role="alert"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Pratinjau cabang', exact: true }).click();
    await expect(publishBranch).toBeEnabled();
    await publishBranch.click();
    await expect(page.getByText('Cabang tampil di katalog', { exact: true })).toBeVisible();
    await page.screenshot({
      path: resolve(output, 'screenshots', 'admin-branch-1280.png'),
      fullPage: true,
    });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'Tarik cabang', exact: true }).click();
    await expect(page.getByText('Cabang belum tampil di katalog', { exact: true })).toBeVisible();
    const branch = await sql<{
      public_enabled: boolean;
    }>`SELECT public_enabled FROM branches WHERE id=${f.branch}`.execute(f.db);
    expect(branch.rows[0]?.public_enabled).toBe(false);
    const branchCounts = await f.counts();
    for (const table of ['inventory_ledger', 'stock_reservations', 'customers'])
      expect(branchCounts.find((r) => r.table_name === table)).toEqual(
        counts.find((r) => r.table_name === table),
      );
    await page.close();
  } finally {
    await browser.close();
    await stop(web);
    await stop(api);
  }
}
