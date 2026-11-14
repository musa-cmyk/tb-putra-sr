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
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P2 browser konfirmasi harga manual', () => {
  it('harga manual UI, gabungan diskon, checker independen dan penolakan izin terbaru', async () => {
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
      server: Awaited<ReturnType<typeof salesManualHttp>> | undefined,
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
      const f = await salesConfirmManualFixture(pg.database);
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
      await sql`UPDATE users SET password_hash=${passwordHash},version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.cashier.userId}`.execute(
        f.db,
      );
      await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by)
        VALUES(${randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
        f.db,
      );
      const order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
      const counters = async () =>
        (
          await sql<{
            receipts: string;
            audits: string;
            events: string;
            stock: unknown;
            ledgers: string;
            reservations: string;
          }>`SELECT
        (SELECT count(*) FROM sales_order_confirmations) receipts,
        (SELECT count(*) FROM audit_logs WHERE action='sales.order.confirmed') audits,
        (SELECT count(*) FROM outbox_events WHERE event_type='sales.order.confirmed') events,
        (SELECT jsonb_agg(to_jsonb(b) ORDER BY sku_id,stock_location_id) FROM stock_balances b) stock,
        (SELECT count(*) FROM inventory_ledger) ledgers,(SELECT count(*) FROM stock_reservations) reservations`.execute(
            f.db,
          )
        ).rows;
      const start = async () => {
        server = await salesManualHttp({ ...f, config });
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

      // Harga pertama benar-benar disiapkan dan diterapkan lewat browser/sesi login ini.
      await page.getByRole('link', { name: 'Harga draf', exact: true }).click();
      await page.getByLabel('Nomor draf', { exact: true }).selectOption(order.id);
      await browserExpect(page.getByLabel('Harga usulan baris 1')).toHaveValue('10.01');
      await page.getByLabel('Harga usulan baris 1').fill('9,50');
      await page.getByLabel('Alasan baris 1', { exact: true }).selectOption(f.manualReason);
      await page
        .getByLabel('Catatan baris 1 (wajib)', { exact: true })
        .fill('Konfirmasi harga browser sintetis');
      const preparing = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `/api/v1/sales-orders/${order.id}/manual-price-proposals` &&
          r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Periksa dan simpan proposal', exact: true }).click();
      const prepared = await preparing;
      expect(prepared.status()).toBe(201);
      const proposal = ((await prepared.json()) as { data: { id: string } }).data;
      const applying = page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith('/apply') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Terapkan ke draf', exact: true }).click();
      expect((await applying).status()).toBe(200);
      await browserExpect(page.getByLabel('Harga usulan baris 1')).toHaveValue('9.50');
      proof.checks.push('REAL_BROWSER_MANUAL_PREPARE_AND_APPLY_SAME_SESSION');
      // Berikutnya hanya setup native yang memakai ID sesi browser canonical, bukan sesi/JWT palsu.
      const maker = (
        await sql<{
          created_by: string;
          maker_session_id: string;
          maker_security_epoch: number;
        }>`SELECT created_by,maker_session_id,maker_security_epoch FROM sales_manual_price_proposals WHERE company_id=${f.company} AND id=${proposal.id}`.execute(
          f.db,
        )
      ).rows[0]!;
      const actor = {
        companyId: f.company,
        userId: maker.created_by,
        sessionId: maker.maker_session_id,
        securityEpoch: maker.maker_security_epoch,
        requestId: randomUUID(),
      };
      expect(actor.userId).toBe(f.cashier.userId);
      expect(actor.sessionId).not.toBe(f.cashier.sessionId);
      const combined = await f.applied({
        actor,
        price: '9.50',
        qtys: ['1.0000', '1.0000', '1.0000'],
        lineDiscount: '0.03',
        invoice: '0.02',
      });
      const below = await f.applied({ actor, price: '8.00' }),
        denied = await f.applied({ actor });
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

      const availableTables = (
        await sql<{
          table_name: string;
        }>`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`.execute(
          f.db,
        )
      ).rows.map((r) => r.table_name);
      proof.observedFinancialTables = availableTables.filter((t) =>
        /payment|receiv|cash|deposit/.test(t),
      );
      const protectedTables = [
        'stock_balances',
        'inventory_ledger',
        'stock_reservations',
        'approval_requests',
        'approval_actions',
        ...proof.observedFinancialTables,
      ];
      const immutable = async () => {
        const rows: Record<string, unknown[]> = {};
        for (const t of protectedTables)
          rows[t] = (
            await sql`SELECT to_jsonb(t) row FROM ${sql.table(t)} t ORDER BY to_jsonb(t)::text`.execute(
              f.db,
            )
          ).rows;
        return rows;
      };
      const immutableBefore = await immutable(),
        before = await counters();
      for (const [id, total, name] of [
        [order.id, '10.00', 'manual-ui'],
        [combined.order.id, '31.00', 'combined-discount'],
        [below.order.id, '9.00', 'approved-below-minimum'],
      ]) {
        await load(id!);
        await capture('confirm-' + name + '-draft');
        const response = await click(id!);
        expect(response.status()).toBe(200);
        expect(((await response.json()) as Envelope).data).toMatchObject({
          status: 'CONFIRMED',
          version_no: 3,
          manual_price_applied: true,
          grand_total: total,
        });
        await browserExpect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
        await browserExpect(
          page.getByRole('button', { name: 'Konfirmasi order contoh', exact: true }),
        ).toHaveCount(0);
        const saved = (
          await sql<{
            status: string;
            version_no: number;
            grand_total: string;
          }>`SELECT status,version_no,grand_total FROM sales_orders WHERE company_id=${f.company} AND id=${id!}`.execute(
            f.db,
          )
        ).rows[0];
        expect(saved).toEqual({ status: 'CONFIRMED', version_no: 3, grand_total: total });
        await load(id!);
        await browserExpect(page.getByText('CONFIRMED', { exact: true })).toBeVisible();
        proof.checks.push('BROWSER_CONFIRM_READBACK_' + name);
      }
      expect(await immutable()).toEqual(immutableBefore);
      const after = await counters();
      expect(after[0]).toMatchObject({
        ...before[0],
        receipts: String(Number(before[0]!.receipts) + 3),
        audits: String(Number(before[0]!.audits) + 3),
        events: String(Number(before[0]!.events) + 3),
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await capture('confirm-manual-success-mobile');
      await load(denied.order.id);
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.override')`.execute(
        f.db,
      );
      const deniedBefore = await counters();
      expect((await click(denied.order.id)).status()).toBe(403);
      expect(await counters()).toEqual(deniedBefore);
      expect(await immutable()).toEqual(immutableBefore);
      await capture('confirm-manual-permission-rejected-mobile');
      proof.checks.push('BROWSER_CURRENT_OVERRIDE_DENY_NO_EFFECT');
      proof.checks.push('NO_NEW_APPROVAL_STOCK_PAYMENT_RECEIVABLE_EFFECT');
      proof.result = 'PASS';
    } finally {
      if (monitor) clearInterval(monitor);
      await browser?.close();
      await stopWeb();
      await server?.app.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(
        join(output, 'sales-confirm-manual-browser-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'operations-web-output.txt'), log);
    }
  }, 240000);
});
