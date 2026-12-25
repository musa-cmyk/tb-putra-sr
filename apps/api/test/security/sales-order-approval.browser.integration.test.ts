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
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { salesDeliveryHttp } from '../helpers/sales-delivery-http.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P7 browser G2', () => {
  it('pengajuan, RETURN/revisi, REJECT/pemulihan, APPROVE delivery dan pembatalan', async () => {
    const root = process.cwd(),
      output = process.env.LOCAL024_OUTPUT!;
    const copy = JSON.parse(
      await readFile(join(root, '.local/sales-approval-operations-build-current.json'), 'utf8'),
    ) as { app: string; output: string; mode: string };
    if (
      !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\') ||
      !['development', 'production'].includes(copy.mode)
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
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;committed=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit;freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      if (r.status !== 0) throw Error('Kapasitas tidak dapat dibaca.');
      const m = JSON.parse(r.stdout) as {
        available: number;
        committed: number;
        limit: number;
        freeC: number;
        freeD: number;
      };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...m });
      if (
        m.available < (incrementalGiB + 1) * 1024 ** 3 ||
        m.committed / m.limit >= 0.9 ||
        m.freeD < 10 * 1024 ** 3 ||
        19466752000 - m.freeD > 7 * 1024 ** 3 ||
        m.freeC < 12 * 1024 ** 3 ||
        23016873984 + 4127875072 - m.freeC > 5 * 1024 ** 3
      )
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
      const f = await salesOrderApprovalFixture(pg.database);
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
      await sql`UPDATE users SET password_hash=${passwordHash},version_no=version_no+1 WHERE company_id=${f.company} AND id IN(${f.cashier.userId},${f.checker.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='inventory.reservation.read' ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
        VALUES(${randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
        f.db,
      );
      const order = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ fulfillment_type: 'DELIVERY' }),
        f.context,
      );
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
            copy.mode === 'production' ? 'start' : 'dev',
            copy.app,
            ...(copy.mode === 'production' ? [] : ['--webpack']),
            '--hostname',
            '127.0.0.1',
            '--port',
            String(port),
          ],
          {
            cwd: root,
            env: {
              ...clean,
              NODE_ENV: copy.mode === 'production' ? 'production' : 'development',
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
        await page.getByLabel('Kode pesanan', { exact: true }).fill(id);
        const response = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === `/api/v1/sales-orders/${id}` &&
            r.request().method() === 'GET',
        );
        await page.getByRole('button', { name: 'Muat pesanan', exact: true }).click();
        const result = await response;
        expect(result.status()).toBe(200);
        const data = ((await result.json()) as Envelope).data;
        await browserExpect(
          page.getByRole('button', { name: 'Muat pesanan', exact: true }),
        ).toBeEnabled({ timeout: 30000 });
        return data;
      };
      const capture = async (name: string, target = page) => {
        await target.screenshot({ path: join(output, name + '.png'), fullPage: true });
        proof.screenshots.push(name + '.png');
        const axe = await new AxeBuilder({ page: target }).analyze();
        proof.axe.push({ name, violations: axe.violations });
        expect(axe.violations).toHaveLength(0);
        expect(
          await target.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      };

      const checkerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } }),
        checker = await checkerContext.newPage();
      const loginChecker = async () => {
        const username = (
          await sql<{
            username: string;
          }>`SELECT username FROM users WHERE company_id=${f.company} AND id=${f.checker.userId}`.execute(
            f.db,
          )
        ).rows[0]!.username;
        await checker.goto(origin + '/login');
        await checker.locator('#username').fill(username);
        await checker.locator('#password').fill(password);
        await checker.locator('button[type="submit"]').click();
        await browserExpect(checker).toHaveURL(/\/select-context$/, { timeout: 30000 });
        await checker
          .locator('label')
          .filter({ hasText: 'Gudang Data contoh' })
          .filter({ hasText: 'Counter Data contoh' })
          .getByRole('radio')
          .check();
        await checker.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
        await browserExpect(checker).toHaveURL(origin + '/', { timeout: 30000 });
      };
      await loginChecker();
      const propose = async (id: string) => {
        await page.goto(origin + '/sales/manual-pricing');
        await page.getByLabel('Nomor draf', { exact: true }).selectOption(id);
        await page.getByLabel('Harga usulan baris 1', { exact: true }).fill('7.00');
        await page.getByLabel('Alasan baris 1', { exact: true }).selectOption(f.manualReason);
        await page
          .getByLabel('Catatan baris 1 (wajib)', { exact: true })
          .fill('Pengajuan browser sintetis');
        await page
          .getByRole('button', { name: 'Periksa dan simpan proposal', exact: true })
          .click();
        await browserExpect(
          page.getByRole('heading', { name: 'Ringkasan proposal', exact: true }),
        ).toBeVisible();
        const response = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === `/api/v1/sales-orders/${id}/confirm` &&
            r.request().method() === 'POST',
        );
        await page
          .getByRole('button', { name: 'Konfirmasi dan ajukan pesanan', exact: true })
          .click();
        const r = await response;
        expect(r.status()).toBe(200);
        await browserExpect(page).toHaveURL(/\/sales\/confirm\?order=/, { timeout: 30000 });
        const saved = await load(id);
        await browserExpect(page.getByText('PENDING_APPROVAL', { exact: true })).toBeVisible();
        return (saved.approval as { request_id: string }).request_id;
      };
      const decision = async (id: string, action: 'APPROVE' | 'RETURN' | 'REJECT' | 'CANCEL') => {
        await checker.goto(origin + '/approvals/' + id);
        const labels = {
          APPROVE: 'Setujui',
          RETURN: 'Kembalikan untuk revisi',
          REJECT: 'Tolak',
          CANCEL: 'Batalkan permintaan',
        };
        await checker.getByRole('button', { name: labels[action], exact: true }).click();
        if (action === 'RETURN' || action === 'REJECT')
          await checker
            .getByLabel('Komentar keputusan', { exact: true })
            .fill('Keputusan pemeriksa browser sintetis');
        const response = checker.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === `/api/v1/approval-requests/${id}/actions` &&
            r.request().method() === 'POST',
        );
        await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
        expect((await response).status()).toBe(201);
      };
      const recalc = async () => {
        const response = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === `/api/v1/sales-orders/${order.id}` &&
            r.request().method() === 'PATCH',
        );
        await page
          .getByRole('button', { name: 'Hitung ulang draf dan simpan pilihan', exact: true })
          .click();
        expect((await response).status()).toBe(200);
        await browserExpect(
          page.getByText('Pilihan tersimpan dan draf dihitung ulang.', { exact: false }),
        ).toBeVisible();
      };
      if (process.env.LOCAL025_APPROVAL_TEST_MODE === 'browser-approved') {
        const id = await propose(order.id);
        await decision(id, 'APPROVE');
        await load(order.id);
        await browserExpect(page.getByText('APPROVED', { exact: true })).toBeVisible();
        await browserExpect(
          page
            .getByLabel('Alasan pembatalan', { exact: true })
            .locator('option[value="' + f.cancelReason + '"]'),
        ).toHaveCount(1);
        await capture('g2-approved-delivery-ready-desktop');
        proof.checks.push('BROWSER_APPROVED_CANONICAL_READBACK_AND_CANCELLATION_CONTEXT_READY');
        proof.result = 'PASS';
        return;
      }
      const first = await propose(order.id);
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      await capture('g2-pending-desktop');
      proof.checks.push('BROWSER_MANUAL_CONFIRM_PENDING_NO_RESERVATION');
      await decision(first, 'RETURN');
      await load(order.id);
      await browserExpect(page.getByText('RETURNED', { exact: true })).toBeVisible();
      await recalc();
      await capture('g2-returned-revision-desktop');
      proof.checks.push('BROWSER_CANONICAL_RETURN_EDIT_RETURNED');
      const second = await propose(order.id);
      expect(second).not.toBe(first);
      await decision(second, 'REJECT');
      await load(order.id);
      await page.setViewportSize({ width: 390, height: 844 });
      await browserExpect(
        page.getByRole('button', { name: 'Tinjau pemulihan pesanan', exact: true }),
      ).toBeDisabled();
      await page
        .getByLabel('Catatan pemulihan', { exact: true })
        .fill('Revisi setelah penolakan browser sintetis');
      await page.getByRole('button', { name: 'Tinjau pemulihan pesanan', exact: true }).click();
      await capture('g2-revise-review-mobile');
      let response = page.waitForResponse((r) =>
        new URL(r.url()).pathname.endsWith('/approval-recovery'),
      );
      await page.getByRole('button', { name: 'Ya, pulihkan pesanan', exact: true }).click();
      expect((await response).status()).toBe(200);
      await browserExpect(page.getByText('RETURNED', { exact: true })).toBeVisible();
      await capture('g2-revised-mobile');
      expect(
        (
          await sql<{
            status: string;
          }>`SELECT status FROM approval_requests WHERE company_id=${f.company} AND id=${second}`.execute(
            f.db,
          )
        ).rows[0]!.status,
      ).toBe('REJECTED');
      proof.checks.push('BROWSER_REJECT_G2_REVISE_REQUIRED_NOTE_IMMUTABLE_REQUEST');
      const observed = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM sales_orders WHERE company_id=${f.company} AND id=${order.id}`.execute(
          f.db,
        )
      ).rows[0]!.version_no;
      await f.writer.update(
        f.cashier,
        randomUUID(),
        order.id,
        observed,
        { fulfillment_type: 'DELIVERY' },
        f.context,
      );
      response = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `/api/v1/sales-orders/${order.id}` &&
          r.request().method() === 'PATCH',
      );
      await page
        .getByRole('button', { name: 'Hitung ulang draf dan simpan pilihan', exact: true })
        .click();
      expect((await response).status()).toBe(409);
      await load(order.id);
      proof.checks.push('BROWSER_STALE_VERSION_REJECTED_NO_SILENT_RETRY');
      await recalc();
      await page.setViewportSize({ width: 1280, height: 900 });
      const third = await propose(order.id);
      await decision(third, 'APPROVE');
      await load(order.id);
      await browserExpect(page.getByText('APPROVED', { exact: true })).toBeVisible();
      expect(
        (
          await sql<{
            status: string;
            expires_at: Date | null;
          }>`SELECT status,expires_at FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${order.id}`.execute(
            f.db,
          )
        ).rows,
      ).toEqual([{ status: 'ACTIVE', expires_at: null }]);
      await capture('g2-approved-delivery-desktop');
      proof.checks.push('BROWSER_FINAL_APPROVAL_DELIVERY_ONE_MANUAL_RELEASE_RESERVATION');
      await page.getByLabel('Alasan pembatalan', { exact: true }).selectOption(f.cancelReason);
      await page
        .getByLabel('Catatan pembatalan', { exact: true })
        .fill('Pesanan contoh selesai ditinjau');
      await page.getByRole('button', { name: 'Tinjau pembatalan pesanan', exact: true }).click();
      response = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/cancel'));
      await page.getByRole('button', { name: 'Ya, batalkan pesanan ini', exact: true }).click();
      expect((await response).status()).toBe(200);
      await browserExpect(page.getByText('CANCELLED', { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await capture('g2-approved-cancelled-mobile');
      proof.checks.push('BROWSER_APPROVED_CANCEL_RELEASES_OWN_STOCK');
      const other = await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({ fulfillment_type: 'DELIVERY' }),
          f.context,
        ),
        cancelRequest = await propose(other.id);
      await decision(cancelRequest, 'CANCEL');
      await load(other.id);
      await page.getByLabel('Tindakan pemulihan', { exact: true }).selectOption('CANCEL');
      await page
        .getByLabel('Alasan pembatalan pemulihan', { exact: true })
        .selectOption(f.cancelReason);
      await page
        .getByLabel('Catatan pemulihan', { exact: true })
        .fill('Pembatalan pesanan sintetis melalui G2');
      await page.getByRole('button', { name: 'Tinjau pemulihan pesanan', exact: true }).click();
      await capture('g2-cancel-review-mobile');
      response = page.waitForResponse((r) =>
        new URL(r.url()).pathname.endsWith('/approval-recovery'),
      );
      await page.getByRole('button', { name: 'Ya, pulihkan pesanan', exact: true }).click();
      expect((await response).status()).toBe(200);
      await browserExpect(page.getByText('CANCELLED', { exact: true })).toBeVisible();
      await capture('g2-cancelled-mobile');
      proof.checks.push('BROWSER_TERMINAL_CANCEL_G2_CANCEL_REASON_NOTE');
      expect(
        (
          await sql`SELECT qty_balance::text,reserved_qty::text,available_qty::text FROM stock_balances WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND stock_location_id=${f.location}`.execute(
            f.db,
          )
        ).rows[0],
      ).toMatchObject({ qty_balance: '10.0000', reserved_qty: '0.0000', available_qty: '10.0000' });
      proof.checks.push('BROWSER_STOCK_RECONCILED_NO_PAYMENT_OR_POST');
      proof.result = 'PASS';
    } finally {
      if (monitor) clearInterval(monitor);
      await browser?.close();
      await stopWeb();
      await server?.app.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(
        join(output, 'sales-order-approval-browser-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'operations-web-output.txt'), log);
    }
  }, 360000);
});
