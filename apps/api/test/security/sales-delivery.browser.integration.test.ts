import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect as browserExpect } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import { salesDeliveryHttp } from '../helpers/sales-delivery-http.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };

describe.skipIf(!process.env.LOCAL024_RUN)('L025-RSV-01/02 browser delivery dan pembatalan', () => {
  it('pilih penyerahan tersimpan, config kosong ditolak, reservasi dan pembatalan nyata', async () => {
    const root = process.cwd(),
      output = process.env.LOCAL024_OUTPUT!;
    const copy = JSON.parse(
      await readFile(join(root, '.local/pos-operations-build-current.json'), 'utf8'),
    ) as { app: string; mode: string };
    if (
      !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\') ||
      copy.mode !== 'development'
    )
      throw Error('Salinan Operations tidak sah.');
    const proof = {
      result: 'FAIL',
      checks: [] as string[],
      requests: [] as { method: string; path: string; status: number }[],
      axe: [] as unknown[],
      screenshots: [] as string[],
      resources: [] as unknown[],
      observedFinancialTables: [] as string[],
      ownedClosed: false,
    };
    let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
      server: Awaited<ReturnType<typeof salesDeliveryHttp>> | undefined,
      web: ChildProcess | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined,
      monitor: ReturnType<typeof setInterval> | undefined;
    let log = '';
    function capacity(phase: string, incrementalGiB: number) {
      const r = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      if (r.status !== 0) throw Error('Kapasitas tidak dapat dibaca.');
      const m = JSON.parse(r.stdout) as { available: number; committed: number; limit: number };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...m });
      if (m.available < (incrementalGiB + 1) * 1024 ** 3 || m.committed / m.limit >= 0.9)
        throw Error('Kapasitas tahap browser belum cukup.');
    }
    const stopWeb = async () => {
      if (web && web.exitCode === null && web.signalCode === null) {
        const stopped = new Promise<void>((done) => web!.once('exit', () => done()));
        web.kill();
        await Promise.race([
          stopped,
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(Error('Next sendiri belum berhenti.')), 5000),
          ),
        ]);
      }
    };
    try {
      capacity('sebelum-fixture', 1);
      pg = await local024Postgres();
      const f = await salesReservationFixture(pg.database);
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const port = (probe.address() as { port: number }).port;
      await new Promise<void>((done) => probe.close(() => done()));
      const host = 'confirm-' + randomUUID() + '.localhost',
        origin = `http://${host}:${port}`,
        password = 'Sintetis-' + randomUUID(),
        config = { ...f.config, allowedOrigins: [origin] };
      const passwordHash = await hashPassword(
        password,
        config.password.pepper,
        config.password.pepperId,
      );
      await sql`UPDATE users SET password_hash=${passwordHash},version_no=version_no+1 WHERE company_id=${f.company} AND id IN(${f.cashier.userId},${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='inventory.reservation.read' ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
        VALUES(${randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
        f.db,
      );
      const order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      const start = async () => {
        server = await salesDeliveryHttp({ ...f, config });
        await server.app.listen(0, '127.0.0.1');
        const apiPort = (
          server.app.getHttpAdapter().getInstance().server.address() as { port: number }
        ).port;
        const clean: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env))
          if (
            value &&
            /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programdata)$/i.test(
              key,
            )
          )
            clean[key] = value;
        capacity('sebelum-next', 2);
        web = spawn(
          process.execPath,
          [
            join(root, 'apps/operations-web/node_modules/next/dist/bin/next'),
            'dev',
            copy.app,
            '--webpack',
            '--hostname',
            '127.0.0.1',
            '--port',
            String(port),
          ],
          {
            cwd: root,
            env: {
              ...clean,
              NODE_ENV: 'development',
              INTERNAL_API_BASE: `http://127.0.0.1:${apiPort}`,
              OPERATIONS_API_AUTH_MODE: 'DIRECT',
              NEXT_TELEMETRY_DISABLED: '1',
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        web.stdout?.on('data', (v) => {
          log += v;
        });
        web.stderr?.on('data', (v) => {
          log += v;
        });
        const deadline = Date.now() + 90000;
        for (;;) {
          try {
            if (
              (await fetch(`http://127.0.0.1:${port}/login`, { signal: AbortSignal.timeout(1500) }))
                .ok
            )
              break;
          } catch {
            /* readiness */
          }
          if (web.exitCode !== null || Date.now() > deadline) throw Error('Operations belum siap.');
          await new Promise((done) => setTimeout(done, 200));
        }
      };
      await start();
      monitor = setInterval(() => {
        try {
          capacity('browser-aktif', 0);
        } catch {
          web?.kill();
        }
      }, 10000);
      capacity('sebelum-chromium', 1);
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } }),
        page = await context.newPage();
      page.on('response', (r) => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith('/api/v1/'))
          proof.requests.push({ method: r.request().method(), path, status: r.status() });
      });
      await page.goto(origin + '/login');
      await page.locator('#username').fill(f.cashier.userId);
      await page.locator('#password').fill(password);
      await page.locator('button[type="submit"]').click();
      await browserExpect(page).toHaveURL(/\/select-context$/, { timeout: 30000 });
      await page
        .locator('label')
        .filter({ hasText: 'Gudang Data contoh' })
        .filter({ hasText: 'Counter Data contoh' })
        .getByRole('radio')
        .check();
      await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
      await browserExpect(page).toHaveURL(origin + '/', { timeout: 30000 });

      await page.goto(origin + '/sales/confirm');
      const load = async (id: string) => {
        await page.getByLabel('UUID order', { exact: true }).fill(id);
        const response = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === `/api/v1/sales-orders/${id}` &&
            r.request().method() === 'GET',
        );
        await page.getByRole('button', { name: 'Muat order', exact: true }).click();
        expect((await response).status()).toBe(200);
      };
      const click = async (id: string) => {
        const response = page.waitForResponse(
          (r) => new URL(r.url()).pathname === `/api/v1/sales-orders/${id}/confirm`,
        );
        await page.getByRole('button', { name: 'Konfirmasi order contoh', exact: true }).click();
        return response;
      };
      const capture = async (name: string) => {
        await page.screenshot({ path: join(output, name + '.png'), fullPage: true });
        proof.screenshots.push(name + '.png');
        const axe = await new AxeBuilder({ page }).analyze();
        proof.axe.push({ name, violations: axe.violations });
        expect(axe.violations).toHaveLength(0);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      };

      await load(order.id);
      await browserExpect(page.getByLabel('Penyerahan pesanan', { exact: true })).toHaveValue(
        'PICKUP',
      );
      await page.getByLabel('Penyerahan pesanan', { exact: true }).selectOption('DELIVERY');
      await browserExpect(
        page.getByRole('button', { name: 'Konfirmasi order contoh', exact: true }),
      ).toHaveCount(0);
      expect(
        (await sql`SELECT fulfillment_type FROM sales_orders WHERE id=${order.id}`.execute(f.db))
          .rows[0],
      ).toMatchObject({ fulfillment_type: 'PICKUP' });
      const patch = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/v1/sales-orders/' + order.id &&
          r.request().method() === 'PATCH',
      );
      await page
        .getByRole('button', { name: 'Hitung ulang draf dan simpan pilihan', exact: true })
        .click();
      expect((await patch).status()).toBe(200);
      await browserExpect(
        page.getByText('Pilihan tersimpan dan draf dihitung ulang.', { exact: false }),
      ).toBeVisible();
      await load(order.id);
      await browserExpect(page.getByLabel('Penyerahan pesanan', { exact: true })).toHaveValue(
        'DELIVERY',
      );
      await capture('delivery-saved-desktop');
      proof.checks.push('BROWSER_DELIVERY_CHOICE_PERSISTED_NOT_UNSAVED_AUTHORITY');
      expect((await click(order.id)).status()).toBe(409);
      await browserExpect(
        page.getByRole('status').filter({ hasText: 'Konfigurasi reservasi delivery' }),
      ).toBeVisible();
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      await capture('delivery-no-config-closed');
      proof.checks.push('BROWSER_MISSING_CONFIG_NO_RESERVATION');
      const policy = await f.policy.create(
        f.actor,
        randomUUID(),
        f.policyInput({
          effective_from: new Date(Date.now() + 2000).toISOString(),
          reason: 'Demo sintetis L025-RSV-02 tanpa expiry otomatis',
        }),
      );
      const activation = await f.activateReservationPolicy(policy);
      const wait = new Date(activation.row.effective_from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((done) => setTimeout(done, wait));
      const confirmed = await click(order.id);
      expect(confirmed.status()).toBe(200);
      const receipt = ((await confirmed.json()) as Envelope).data;
      expect(receipt).toMatchObject({
        status: 'CONFIRMED',
        version_no: 3,
        reservation_policy: 'ON_CONFIRM',
        payment_status: 'NOT_STARTED',
      });
      expect(receipt.reservation_ids).toHaveLength(1);
      await browserExpect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
      await capture('delivery-confirmed-desktop');
      proof.checks.push('BROWSER_CONFIRM_RESERVED_CANONICAL');
      const reviewerContext = await browser.newContext({ viewport: { width: 390, height: 844 } }),
        reviewer = await reviewerContext.newPage();
      await reviewer.goto(origin + '/login');
      await reviewer.locator('#username').fill(f.actor.userId);
      await reviewer.locator('#password').fill(password);
      await reviewer.locator('button[type="submit"]').click();
      await browserExpect(reviewer).toHaveURL(/\/select-context$/, { timeout: 30000 });
      await reviewer
        .locator('label')
        .filter({ hasText: 'Gudang Data contoh' })
        .filter({ hasText: 'Counter Data contoh' })
        .getByRole('radio')
        .check();
      await reviewer.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
      await browserExpect(reviewer).toHaveURL(origin + '/', { timeout: 30000 });
      await reviewer.goto(origin + '/inventory/reservations');
      await browserExpect(reviewer.getByText(order.document_no, { exact: true })).toBeVisible();
      await browserExpect(reviewer.getByText('Pesanan penjualan', { exact: true })).toBeVisible();
      await reviewer.screenshot({
        path: join(output, 'delivery-reservation-mobile.png'),
        fullPage: true,
      });
      proof.screenshots.push('delivery-reservation-mobile.png');
      const inventoryAxe = await new AxeBuilder({ page: reviewer }).analyze();
      proof.axe.push({ name: 'delivery-reservation-mobile', violations: inventoryAxe.violations });
      expect(inventoryAxe.violations).toHaveLength(0);
      expect(
        await reviewer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await reviewerContext.close();
      await page.setViewportSize({ width: 390, height: 844 });
      proof.checks.push('BROWSER_INVENTORY_READ_SALES_SOURCE');
      await page.goto(origin + '/sales/confirm');
      await load(order.id);
      const review = page.getByRole('button', { name: 'Tinjau pembatalan pesanan', exact: true });
      await browserExpect(review).toBeDisabled();
      await page.getByLabel('Alasan pembatalan', { exact: true }).selectOption(f.cancelReason);
      await browserExpect(review).toBeDisabled();
      await page
        .getByLabel('Catatan pembatalan', { exact: true })
        .fill('Demo L025-RSV-02: pembatalan eksplisit melepaskan cadangan');
      await review.click();
      await browserExpect(
        page.getByRole('button', { name: 'Ya, batalkan pesanan ini', exact: true }),
      ).toBeVisible();
      await capture('delivery-cancel-review-mobile');
      proof.checks.push('BROWSER_CANCEL_REASON_NOTE_REVIEW_REQUIRED');
      const cancelled = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/v1/sales-orders/' + order.id + '/cancel',
      );
      await page.getByRole('button', { name: 'Ya, batalkan pesanan ini', exact: true }).click();
      expect((await cancelled).status()).toBe(200);
      await browserExpect(page.getByText('CANCELLED', { exact: true })).toBeVisible();
      await load(order.id);
      await browserExpect(page.getByText('CANCELLED', { exact: true })).toBeVisible();
      await capture('delivery-cancelled-mobile');
      const balance = (
        await sql`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
          f.db,
        )
      ).rows[0];
      expect(balance).toMatchObject({
        qty_balance: '10.0000',
        reserved_qty: '0.0000',
        available_qty: '10.0000',
      });
      expect(
        (
          await sql`SELECT status,expires_at FROM stock_reservations WHERE sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
      ).toEqual([{ status: 'CANCELLED', expires_at: null }]);
      proof.checks.push('BROWSER_CANCEL_RELEASE_AND_READBACK_NO_LEDGER_OR_PAYMENT');
      proof.result = 'PASS';
    } finally {
      if (monitor) clearInterval(monitor);
      await browser?.close();
      await stopWeb();
      await server?.app.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(
        join(output, 'sales-delivery-browser-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'operations-web-output.txt'), log);
    }
  }, 240000);
});
