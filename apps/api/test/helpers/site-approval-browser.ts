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

export async function siteApprovalBrowser(f: Awaited<ReturnType<typeof publicFixture>>) {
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
  const host = 'site-approval-' + crypto.randomUUID() + '.localhost',
    origin = `http://${host}:${port}`,
    password = 'Data-contoh-' + crypto.randomUUID();
  const config = f.config;
  const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
  await sql`UPDATE users SET password_hash=${hash},version_no=version_no+1 WHERE company_id=${f.company} AND id IN (${f.actor.userId},${f.checker.userId})`.execute(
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
    const publicSite = () =>
      fetch('http://127.0.0.1:' + apiPort + '/api/v1/public/site', {
        headers: { 'x-tbpsr-routed-host': f.host },
      });
    const old = ((await (await publicSite()).json()) as { data: unknown }).data;
    await page.locator('#site-name').fill('Publikasi disetujui Data contoh');
    await page.getByRole('button', { name: 'Pratinjau situs', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Pratinjau situs', exact: true })).toContainText(
      'Publikasi disetujui Data contoh',
    );
    const requestResponse = page.waitForResponse(
      (r) => r.url().endsWith('/publication/site/requests') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Ajukan penerbitan', exact: true }).click();
    const response = await requestResponse;
    expect(response.status(), await response.text()).toBe(201);
    const receipt = ((await response.json()) as { data: { id: string; document_no: string } }).data;
    await expect(page.getByText(/Situs belum berubah/)).toBeVisible();
    expect(((await (await publicSite()).json()) as { data: unknown }).data).toEqual(old);
    mkdirSync(resolve(output, 'screenshots'), { recursive: true });
    const capture = async (p: typeof page, name: string) => {
      for (const width of [360, 820, 1280]) {
        await p.setViewportSize({ width, height: 900 });
        expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await new AxeBuilder({ page: p }).analyze()).violations).toEqual([]);
        await p.screenshot({
          path: resolve(output, 'screenshots', name + '-' + width + '.png'),
          fullPage: true,
        });
      }
    };
    await capture(page, 'site-approval-maker-pending');
    await page.getByRole('link', { name: 'Tinjau pengajuan', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: receipt.document_no, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Setujui', exact: true })).toHaveCount(0);
    const checkerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } }),
      checker = await checkerContext.newPage();
    await checker.goto(origin + '/login');
    await checker.locator('#username').fill(f.checker.userId);
    await checker.locator('#password').fill(password);
    await checker.locator('button[type="submit"]').click();
    await expect(checker).toHaveURL(/\/select-context$/, { timeout: 20000 });
    await checker.goto(origin + '/approvals/' + receipt.id);
    await expect(
      checker.getByRole('heading', { name: receipt.document_no, exact: true }),
    ).toBeVisible();
    await expect(checker.locator('body')).toContainText('Publikasi disetujui Data contoh');
    await expect(checker.locator('body')).not.toContainText('PRIVATE_');
    await capture(checker, 'site-approval-checker');
    const approve = async () => {
      await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
      const result = checker.waitForResponse(
        (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
      );
      await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
      return result;
    };
    const approved = await approve();
    expect(approved.status(), await approved.text()).toBe(201);
    expect(((await (await publicSite()).json()) as { data: { name: string } }).data.name).toBe(
      'Publikasi disetujui Data contoh',
    );
    await capture(checker, 'site-approval-approved');
    // New request snapshots current settings; drift before checker must reject and keep old publication.
    await page.goto(origin + '/admin/publication/site');
    await expect(page.locator('#site-name')).toHaveValue('Publikasi disetujui Data contoh');
    await page.locator('#site-name').fill('Usulan kedua Data contoh');
    await page.getByRole('button', { name: 'Pratinjau situs', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Ajukan penerbitan', exact: true }),
    ).toBeEnabled();
    const secondResponse = page.waitForResponse(
      (r) => r.url().endsWith('/publication/site/requests') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Ajukan penerbitan', exact: true }).click();
    const second = await secondResponse;
    expect(second.status()).toBe(201);
    const secondId = ((await second.json()) as { data: { id: string } }).data.id;
    await sql`UPDATE company_settings SET version_no=version_no+1 WHERE company_id=${f.company} AND setting_key='public_site.hero' AND effective_to IS NULL`.execute(
      f.db,
    );
    await checker.goto(origin + '/approvals/' + secondId);
    await expect(checker.getByRole('button', { name: 'Setujui', exact: true })).toBeVisible();
    const rejected = await approve();
    expect(rejected.status(), await rejected.text()).toBe(409);
    expect(((await (await publicSite()).json()) as { data: { name: string } }).data.name).toBe(
      'Publikasi disetujui Data contoh',
    );
    expect(
      await f.db
        .selectFrom('approval_actions')
        .select('id')
        .where('approval_request_id', '=', secondId)
        .execute(),
    ).toEqual([]);
    await capture(checker, 'site-approval-drift-rejected');
    // PUB-APR-009: root version changed; only non-activating RETURN is allowed.
    await sql`UPDATE company_settings SET version_no=version_no+1 WHERE company_id=${f.company} AND setting_key='public_site.publication' AND effective_to IS NULL`.execute(
      f.db,
    );
    await checker.reload();
    await checker.getByRole('button', { name: 'Kembalikan untuk revisi', exact: true }).click();
    await checker
      .locator('#approval-comment')
      .fill('Versi situs berubah; tinjau kembali Data contoh');
    const returnedResponse = checker.waitForResponse(
      (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
    );
    await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
    const returned = await returnedResponse;
    expect(returned.status(), await returned.text()).toBe(201);
    expect(((await (await publicSite()).json()) as { data: { name: string } }).data.name).toBe(
      'Publikasi disetujui Data contoh',
    );
    await capture(checker, 'site-approval-stale-returned');
    await page.goto(origin + '/approvals/' + secondId);
    await page.getByRole('link', { name: 'Buat pengajuan publikasi baru', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('supersedes=' + secondId));
    await expect(page.locator('#site-name')).toHaveValue('Publikasi disetujui Data contoh');
    await page.locator('#site-name').fill('Publikasi setelah revisi Data contoh');
    await page.getByRole('button', { name: 'Pratinjau situs', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Ajukan penerbitan', exact: true }),
    ).toBeEnabled();
    const replacementResponse = page.waitForResponse(
      (r) => r.url().endsWith('/publication/site/requests') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Ajukan penerbitan', exact: true }).click();
    const replacement = await replacementResponse;
    expect(replacement.status(), await replacement.text()).toBe(201);
    const renewed = (
      (await replacement.json()) as { data: { id: string; supersedes_approval_request_id: string } }
    ).data;
    expect(renewed.supersedes_approval_request_id).toBe(secondId);
    await capture(page, 'site-approval-replacement-pending');
    await checker.goto(origin + '/approvals/' + renewed.id);
    await expect(checker.getByRole('button', { name: 'Setujui', exact: true })).toBeVisible();
    const renewedApproval = await approve();
    expect(renewedApproval.status(), await renewedApproval.text()).toBe(201);
    expect(((await (await publicSite()).json()) as { data: { name: string } }).data.name).toBe(
      'Publikasi setelah revisi Data contoh',
    );
    await capture(checker, 'site-approval-replacement-approved');
    await checkerContext.close();
    await context.close();
  } finally {
    await browser.close();
    await stop(web);
    await stop(api);
  }
}
