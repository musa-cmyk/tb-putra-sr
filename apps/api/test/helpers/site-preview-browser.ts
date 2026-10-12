import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import type { publicFixture } from './public.fixture.js';

export async function sitePreviewBrowser(f: Awaited<ReturnType<typeof publicFixture>>) {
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
  const host = 'site-review-' + crypto.randomUUID() + '.localhost',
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
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(origin + '/login');
    await page.locator('#username').fill(f.actor.userId);
    await page.locator('#password').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(/\/select-context$/, { timeout: 20000 });

    await page.goto(origin + '/admin/publication/site');
    await expect(page.locator('#site-name')).toHaveValue(
      'TB Putra SR - Demo Sintetis (Data contoh)',
    );
    await expect(page.getByRole('link', { name: 'Pengaturan situs', exact: true })).toBeVisible();
    const before = {
      counts: await f.counts(),
      settings: (
        await sql`SELECT to_jsonb(s) value FROM company_settings s WHERE company_id=${f.company} ORDER BY id`.execute(
          f.db,
        )
      ).rows,
    };
    const preview = page.getByRole('button', { name: 'Pratinjau situs', exact: true });
    const result = page.getByRole('region', { name: 'Pratinjau situs', exact: true });
    await page.locator('#site-name').fill('Situs contoh untuk review');
    await page.locator('#site-whatsapp').fill('+6285642105222');
    await preview.click();
    await expect(result).toBeVisible();
    await expect(result).toContainText('Situs contoh untuk review');
    await expect(result).toContainText('WhatsApp: 6285642105222');
    await page.locator('#site-name').fill('Nama setelah edit');
    await expect(result).toHaveCount(0);
    let unlock!: () => void, ready!: () => void;
    const held = new Promise<void>((done) => {
      unlock = done;
    });
    const locked = new Promise<void>((done) => {
      ready = done;
    });
    const blocker = f.db.transaction().execute(async (trx) => {
      await sql`LOCK TABLE company_hostnames IN ACCESS EXCLUSIVE MODE`.execute(trx);
      ready();
      await held;
    });
    await locked;
    try {
      await preview.click();
      await expect(preview).toBeDisabled();
      await page.locator('#site-name').fill('Nama yang sempat berubah');
      await page.locator('#site-name').fill('Nama setelah edit');
    } finally {
      unlock();
      await blocker;
    }
    await expect(preview).toBeEnabled();
    await expect(result).toHaveCount(0);
    await preview.click();
    await expect(result).toContainText('Nama setelah edit');
    mkdirSync(resolve(output, 'screenshots'), { recursive: true });
    for (const width of [360, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({
        path: resolve(output, 'screenshots', 'admin-site-preview-' + width + '.png'),
        fullPage: true,
      });
    }
    await page.locator('#site-name').fill('<script>contoh</script>');
    await preview.click();
    await expect(page.locator('.notice-error[role="alert"]')).toContainText('Isian belum sah');
    await expect(result).toHaveCount(0);
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.locator('#site-name')).toHaveValue(
      'TB Putra SR - Demo Sintetis (Data contoh)',
    );
    await expect(page.locator('.notice-error[role="alert"]')).toHaveCount(0);
    expect(
      (
        await sql`SELECT to_jsonb(s) value FROM company_settings s WHERE company_id=${f.company} ORDER BY id`.execute(
          f.db,
        )
      ).rows,
    ).toEqual(before.settings);
    expect(await f.counts()).toEqual(before.counts);
    const publish = page.getByRole('button', { name: 'Terbitkan situs', exact: true });
    await expect(publish).toBeDisabled();
    await page.locator('#site-name').fill('Situs terbit Data contoh');
    await preview.click();
    await expect(publish).toBeEnabled();
    // Another permitted fixture edit must invalidate the full setting-version vector.
    await sql`UPDATE company_settings SET version_no=version_no+1 WHERE company_id=${f.company} AND setting_key='public_site.hero' AND active AND effective_to IS NULL`.execute(
      f.db,
    );
    await publish.click();
    await expect(page.locator('.notice-error[role="alert"]')).toContainText('Pengaturan berubah');
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: 'Muat ulang', exact: true }).click();
    await expect(page.locator('#site-name')).toHaveValue(
      'TB Putra SR - Demo Sintetis (Data contoh)',
    );
    await page.locator('#site-name').fill('Situs terbit Data contoh');
    await page.getByLabel('Judul halaman', { exact: true }).fill('Judul diterbitkan Data contoh');
    await page
      .getByLabel('Deskripsi halaman', { exact: true })
      .fill('Deskripsi diterbitkan Data contoh');
    await preview.click();
    await expect(result).toContainText('Judul diterbitkan Data contoh');
    await expect(result).toContainText('Deskripsi diterbitkan Data contoh');
    await expect(publish).toBeEnabled();
    const publishedResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/publication/site/publish') &&
        response.request().method() === 'POST',
    );
    await publish.click();
    const published = await publishedResponse;
    expect(published.status(), await published.text()).toBe(200);
    await expect(result).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (
            await sql<{
              name: string;
            }>`SELECT value_json->>'name' name FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.profile' AND active AND effective_to IS NULL`.execute(
              f.db,
            )
          ).rows[0]?.name,
      )
      .toBe('Situs terbit Data contoh');
    const publicSite = () =>
      fetch(`http://127.0.0.1:${apiPort}/api/v1/public/site`, {
        headers: { 'x-tbpsr-routed-host': f.host },
      });
    expect((await publicSite()).status).toBe(200);
    expect(
      (
        (await (await publicSite()).json()) as {
          data: { seo: { title: string; description: string } };
        }
      ).data.seo,
    ).toEqual({
      title: 'Judul diterbitkan Data contoh',
      description: 'Deskripsi diterbitkan Data contoh',
    });
    await page.screenshot({
      path: resolve(output, 'screenshots', 'admin-site-published-1280.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Tarik situs', exact: true }).click();
    await expect(page.getByText('Situs belum diterbitkan', { exact: true })).toBeVisible();
    expect((await publicSite()).status).toBe(404);
    await preview.click();
    await expect(publish).toBeEnabled();
    await publish.click();
    await expect(page.getByText('Situs sedang diterbitkan', { exact: true })).toBeVisible();
    expect((await publicSite()).status).toBe(200);
    // Only the disposable fixture loses its preview permission for this negative UI path.
    await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN (SELECT id FROM permissions WHERE code='public.site.preview')`.execute(
      f.db,
    );
    try {
      await page.reload();
      await expect(page.locator('#site-name')).toBeVisible();
      await expect(preview).toHaveCount(0);
      await expect(
        page.getByText('Anda dapat membaca pengaturan, tetapi belum memiliki izin pratinjau.'),
      ).toBeVisible();
    } finally {
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='public.site.preview' ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
    }
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN (SELECT id FROM permissions WHERE code='public.site.read')`.execute(
      f.db,
    );
    try {
      await page.reload();
      await expect(page.locator('#site-name')).toHaveCount(0);
      await expect(page.locator('.notice-error[role="alert"]')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Pengaturan situs', exact: true })).toHaveCount(
        0,
      );
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id IN (SELECT id FROM permissions WHERE code='public.site.read')`.execute(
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
