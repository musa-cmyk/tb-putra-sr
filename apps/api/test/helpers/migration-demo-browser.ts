import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { mkdirSync, readdirSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { assertDemoScanCapacity } from '../../src/modules/migration-demo/demo-resource-guard.js';
import type { DemoBrowserFixture } from './migration-demo-browser-prepare.js';

export async function migrationDemoBrowser(
  fixture: DemoBrowserFixture & {
    reportOnlyBatch?: string;
    replay?: { jobId: string; attachmentId: string; key: string; requestHash: string };
  },
) {
  const { port, origin, password, maker, checker: checkerUser, apiEnvironment } = fixture;
  const source = Buffer.from(fixture.source);
  const waitForScanCapacity = async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        await assertDemoScanCapacity();
        return;
      } catch (error) {
        if (attempt === 9) throw error;
        await new Promise((done) => setTimeout(done, 3000));
      }
    }
  };
  const output = process.env.TBPSR_DEMO_OUTPUT;
  if (!output || !resolve(output).startsWith(resolve(process.cwd(), '.local/demo-import')))
    throw new Error('Bukti browser wajib terisolasi');
  const recordCapacity = async (phase: string) => {
    if (process.platform !== 'win32') return;
    const result = await promisify(execFile)(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$o=Get-CimInstance Win32_OperatingSystem; @{available=[long]$o.FreePhysicalMemory*1024;total=[long]$o.TotalVisibleMemorySize*1024}|ConvertTo-Json -Compress',
      ],
      { windowsHide: true, timeout: 15000, maxBuffer: 4096 },
    );
    const memory = JSON.parse(result.stdout) as { available: number; total: number };
    appendFileSync(
      resolve(output, 'browser-capacity.jsonl'),
      JSON.stringify({
        phase,
        at: new Date().toISOString(),
        ...memory,
        testWorkerRss: process.memoryUsage().rss,
      }) + '\n',
    );
  };
  await recordCapacity('fixture-siap-sebelum-browser');
  for (const directory of [process.cwd(), resolve('apps/operations-web')])
    if (
      readdirSync(directory).some((name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example')
    )
      throw new Error('Konfigurasi noncontoh terdeteksi; browser sintetis diblokir.');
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
  await waitForScanCapacity();
  const browser = await chromium.launch({ headless: true });
  try {
    api = spawn(
      process.execPath,
      fixture.reportOnlyBatch
        ? ['apps/api/test/helpers/migration-demo-browser-api.mjs']
        : [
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
          TBPSR_DEMO_IMPORT_RUN: process.env.TBPSR_DEMO_IMPORT_RUN,
          TBPSR_DEMO_CLAM_VOLUME: process.env.TBPSR_DEMO_CLAM_VOLUME,
          LOCAL_REVIEW_DOCKER: process.env.LOCAL_REVIEW_DOCKER,
          DATABASE_URL: process.env.DATABASE_URL,
          API_ALLOWED_ORIGINS: origin,
          TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
          ...apiEnvironment,
          TBPSR_DEMO_FORBID_SCAN: process.env.TBPSR_DEMO_FORBID_SCAN,
          DB_POOL_MAX: '4',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    api.on('message', (message) => {
      const value = message as { type?: string };
      if (value.type === 'scan-forbidden')
        writeFileSync(resolve(output, 'scan-forbidden.json'), JSON.stringify({ attempted: true }));
      if (value.type === 'scan-capacity')
        appendFileSync(resolve(output, 'scan-capacity.jsonl'), JSON.stringify(value) + '\n');
    });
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

    let context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      acceptDownloads: true,
    });
    let page = await context.newPage();
    const login = async (p: typeof page, username: string) => {
      await p.goto(origin + '/login');
      await p.locator('#username').fill(username);
      await p.locator('#password').fill(password);
      await p.locator('button[type="submit"]').click();
      await expect(p).toHaveURL(/\/select-context$/, { timeout: 20000 });
    };
    await login(page, maker);
    await recordCapacity('api-web-browser-login-siap');
    await page.goto(origin + '/admin/migration');
    await expect(page.getByRole('heading', { name: 'Impor demo Product/SKU' })).toBeVisible();
    if (fixture.reportOnlyBatch) {
      const batchId = fixture.reportOnlyBatch;
      await page.locator('#demo-batch').selectOption(batchId);
      await expect(
        page.getByRole('heading', { name: 'Rekonsiliasi tersedia', exact: true }),
      ).toBeVisible();
      await expect(page.locator('main')).toContainText('MATCH');
      // Tangkap hanya request asli aplikasi untuk menguji endpoint privat dengan identitas yang sama.
      let actorHeaders: Record<string, string> = {};
      page.on('request', (request) => {
        if (request.url().includes('/api/v1/')) actorHeaders = request.headers();
      });
      await recordCapacity('sebelum-guard-permintaan-laporan-ui');
      await assertDemoScanCapacity();
      if (fixture.replay) {
        const replay = fixture.replay;
        const { IdempotencyService } =
          await import('../../src/modules/idempotency/idempotency.service.js');
        const { reportCommand } =
          await import('../../src/modules/migration-demo/migration.schemas.js');
        let sent = false;
        await page.route('**/api/v1/report-jobs', async (route) => {
          if (route.request().method() !== 'POST') {
            await route.continue();
            return;
          }
          const input = reportCommand.safeParse(route.request().postDataJSON());
          const requestHash = input.success
            ? new IdempotencyService().requestHash({ id: batchId, input: input.data })
            : '';
          if (
            sent ||
            requestHash !== replay.requestHash ||
            !replay.key ||
            replay.key.length > 128
          ) {
            writeFileSync(
              resolve(output, 'replay-blocked.json'),
              JSON.stringify({
                fingerprintMatch: requestHash === replay.requestHash,
                duplicate: sent,
              }),
            );
            await route.abort('blockedbyclient');
            return;
          }
          sent = true;
          writeFileSync(
            resolve(output, 'replay-request.json'),
            JSON.stringify(
              {
                requestHash,
                keySha256: createHash('sha256').update(replay.key).digest('hex'),
                jobId: replay.jobId,
              },
              null,
              2,
            ),
          );
          await route.continue({
            headers: { ...route.request().headers(), 'idempotency-key': replay.key },
          });
        });
      }
      const completedResponse = page.waitForResponse(
        async (r) => {
          if (!r.url().includes('/api/v1/report-jobs/') || r.status() !== 200) return false;
          return ((await r.json()) as { data: { status: string } }).data.status === 'COMPLETED';
        },
        { timeout: 110000 },
      );
      const receiptResponse = page.waitForResponse(
        (r) => r.url().endsWith('/report-jobs') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Buat laporan CSV privat', exact: true }).click();
      const receipt = await receiptResponse;
      expect(receipt.status()).toBe(202);
      const job = ((await receipt.json()) as { data: { id: string } }).data.id;
      writeFileSync(
        resolve(output, 'report-receipt.json'),
        JSON.stringify({ batchId, jobId: job, creationStatus: receipt.status() }, null, 2),
      );
      if (fixture.replay) expect(job).toBe(fixture.replay.jobId);
      await expect(
        page.getByRole('button', { name: 'Unduh laporan CSV', exact: true }),
      ).toBeVisible({ timeout: 110000 });
      const requestHeaders = () => ({
        authorization: actorHeaders.authorization ?? '',
        'x-company-id': actorHeaders['x-company-id'] ?? '',
      });
      const statusResponse = await completedResponse;
      expect(statusResponse.status()).toBe(200);
      const report = (
        (await statusResponse.json()) as {
          data: { id: string; status: string; output_attachment_id: string };
        }
      ).data;
      expect(report.id).toBe(job);
      expect(report.status).toBe('COMPLETED');
      if (fixture.replay) expect(report.output_attachment_id).toBe(fixture.replay.attachmentId);
      const instructionResponse = page.waitForResponse((r) =>
        r.url().endsWith('/attachments/' + report.output_attachment_id + '/download'),
      );
      const downloaded = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Unduh laporan CSV', exact: true }).click();
      const instruction = await instructionResponse;
      expect(instruction.status()).toBe(200);
      expect(instruction.headers()['cache-control']).toContain('no-store');
      const downloadUrl = ((await instruction.json()) as { data: { download_url: string } }).data
        .download_url;
      const path = resolve(output, 'laporan-browser.csv');
      await (await downloaded).saveAs(path);
      const bytes = readFileSync(path);
      expect(bytes.toString()).toContain('DEMO-BROWSER-S1');
      await recordCapacity('sesudah-scan-dan-unduh-laporan');
      mkdirSync(resolve(output, 'screenshots'), { recursive: true });
      for (const width of [360, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: resolve(output, 'screenshots', 'demo-private-report-' + width + '.png'),
          fullPage: true,
        });
      }
      await page.getByRole('button', { name: 'Keluar', exact: true }).click();
      await expect(page).toHaveURL(/\/login$/, { timeout: 20000 });
      await context.close();
      context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      page = await context.newPage();
      page.on('request', (request) => {
        if (request.url().includes('/api/v1/')) actorHeaders = request.headers();
      });
      await login(page, checkerUser);
      const batchRequest = page.waitForRequest((r) =>
        r.url().endsWith('/api/v1/migration-batches'),
      );
      await page.goto(origin + '/admin/migration');
      actorHeaders = await (await batchRequest).allHeaders();
      await expect(
        page.getByRole('button', { name: 'Buat laporan CSV privat', exact: true }),
      ).toHaveCount(0);
      // Chromium memakai resolver .localhost yang sama dengan UI; jangan memakai APIRequest Node.
      const deniedStatus = async (url: string) =>
        page.evaluate(async ({ url, headers }) => (await fetch(url, { headers })).status, {
          url,
          headers: requestHeaders(),
        });
      const deniedReport = await deniedStatus('/api/v1/report-jobs/' + job);
      const deniedInstruction = await deniedStatus(
        '/api/v1/attachments/' + report.output_attachment_id + '/download',
      );
      const deniedBytes = await deniedStatus(downloadUrl);
      expect(deniedReport).toBe(403);
      expect(deniedInstruction).toBe(403);
      expect(deniedBytes).toBe(403);
      const anonymous = await page.evaluate(
        async (url) => (await fetch(url, { credentials: 'omit' })).status,
        '/api/v1/attachments/' + report.output_attachment_id + '/download',
      );
      expect(anonymous).toBe(401);
      await page.getByRole('button', { name: 'Keluar', exact: true }).click();
      await expect(page).toHaveURL(/\/login$/, { timeout: 20000 });
      writeFileSync(
        resolve(output, 'report-browser.json'),
        JSON.stringify(
          {
            batchId,
            jobId: job,
            attachmentId: report.output_attachment_id,
            downloadSha256: createHash('sha256').update(bytes).digest('hex'),
            byteSize: bytes.length,
            deniedReport,
            deniedInstruction,
            deniedBytes,
            anonymous,
          },
          null,
          2,
        ),
      );
      await context.close();
      return;
    }
    await page.getByRole('button', { name: 'Buat batch demo', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Draf', exact: true })).toBeVisible();
    const batchId = await page.locator('#demo-batch').inputValue();
    await page
      .locator('#demo-source')
      .setInputFiles({ name: 'demo-browser.json', mimeType: 'application/json', buffer: source });
    await waitForScanCapacity();
    const completeResponse = page.waitForResponse(
      (r) => r.url().endsWith('/attachments/complete') && r.request().method() === 'POST',
      { timeout: 110000 },
    );
    await page.getByRole('button', { name: 'Unggah dan pindai', exact: true }).click();
    const accepted = await completeResponse;
    await recordCapacity('scan-sumber-selesai');
    expect(accepted.status(), await accepted.text()).toBe(200);
    expect(accepted.headers()['cache-control']).toContain('no-store');
    await page.getByRole('button', { name: 'Siapkan pemetaan', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Pemetaan siap', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Periksa dan ajukan tinjauan', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Menunggu pemeriksa', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('table')).toContainText('DEMO-BROWSER-S1');
    mkdirSync(resolve(output, 'screenshots'), { recursive: true });
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const capture = async (p: typeof page, name: string) => {
      for (const width of [360, 820, 1280]) {
        await p.setViewportSize({ width, height: 900 });
        await p.screenshot({
          path: resolve(output, 'screenshots', name + '-' + width + '.png'),
          fullPage: true,
        });
        expect(
          await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          name + ' lebar ' + width,
        ).toBe(true);
        expect((await new AxeBuilder({ page: p }).analyze()).violations).toEqual([]);
      }
    };
    await capture(page, 'demo-preview-maker');
    await page
      .getByRole('link', { name: 'Buka antrean persetujuan untuk meninjau pengajuan' })
      .click();
    await expect(page).toHaveURL(/\/approvals\/[a-f0-9-]{36}$/);
    await expect(page.getByRole('button', { name: 'Setujui', exact: true })).toHaveCount(0);
    const approvalUrl = page.url();
    await context.close();
    const checkerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const checker = await checkerContext.newPage();
    await login(checker, checkerUser);
    await checker.goto(origin + '/admin/migration');
    await expect(
      checker.getByRole('button', { name: 'Buat batch demo', exact: true }),
    ).toBeDisabled();
    await checker.locator('#demo-batch').selectOption(batchId);
    await expect(checker.getByRole('table')).toContainText('DEMO-BROWSER-S1');
    await capture(checker, 'demo-review-checker');
    await checker.goto(approvalUrl);
    await expect(checker).toHaveURL(approvalUrl);
    await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
    const approvalResponse = checker.waitForResponse(
      (r) => r.url().endsWith('/actions') && r.request().method() === 'POST',
    );
    await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
    expect((await approvalResponse).status()).toBe(201);
    await checkerContext.close();
    context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      acceptDownloads: true,
    });
    page = await context.newPage();
    await login(page, maker);
    await recordCapacity('persetujuan-selesai');
    await page.goto(origin + '/admin/migration');
    await page.locator('#demo-batch').selectOption(batchId);
    await expect(page.getByRole('heading', { name: 'Disetujui', exact: true })).toBeVisible();
    await page
      .getByRole('button', { name: 'Simpan Product/SKU yang disetujui', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: 'Tersimpan', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cocokkan hasil impor', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Rekonsiliasi tersedia', exact: true }),
    ).toBeVisible();
    await expect(page.locator('main')).toContainText('MATCH');
    await capture(page, 'demo-reconciled');
    let ready = false;
    for (let i = 0; i < 10; i++) {
      try {
        await assertDemoScanCapacity();
        ready = true;
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 3000));
      }
    }
    expect(ready, 'Scan laporan browser tertahan kapasitas').toBe(true);
    await page.getByRole('button', { name: 'Buat laporan CSV privat', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Unduh laporan CSV', exact: true })).toBeVisible({
      timeout: 110000,
    });
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Unduh laporan CSV', exact: true }).click();
    await (await downloaded).saveAs(resolve(output, 'laporan-browser.csv'));
    await recordCapacity('scan-dan-unduh-laporan-selesai');
    await capture(page, 'demo-private-report');
    await context.close();
  } finally {
    await browser.close();
    await stop(web);
    await stop(api);
  }
}
