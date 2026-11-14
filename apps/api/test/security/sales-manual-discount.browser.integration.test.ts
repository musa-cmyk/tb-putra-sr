import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import { salesManualDiscountBrowserStory } from '../helpers/sales-manual-discount-browser-story.js';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesManualPriceFixture } from '../helpers/sales-manual-price.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL023 browser diskon beberapa baris', () => {
  it('SB-05/06 alokasi proporsional, sisa seri, floor dan batas gabungan', async () => {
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
      mode: 'real-next-development',
      cases: [] as string[],
      requests: [] as { method: string; path: string; status: number }[],
      resources: [] as unknown[],
      screenshots: [] as string[],
      axe: [] as unknown[],
      consoleErrors: [] as string[],
      ownedClosed: false,
    };
    function capacity(phase: string, incrementalGiB: number) {
      const result = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;commit=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      if (result.status !== 0) throw Error('Pengukuran kapasitas gagal.');
      const measured = JSON.parse(result.stdout) as {
        available: number;
        commit: number;
        limit: number;
      };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...measured });
      if (
        measured.available < (incrementalGiB + 1) * 1024 ** 3 ||
        measured.commit / measured.limit >= 0.9
      )
        throw Error('Kapasitas browser tidak cukup.');
    }
    let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
      server: Awaited<ReturnType<typeof salesManualHttp>> | undefined,
      web: ChildProcess | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined,
      monitor: ReturnType<typeof setInterval> | undefined,
      webLog = '';
    try {
      capacity('sebelum-fixture', 1);
      pg = await local024Postgres();
      const f = await salesManualPriceFixture(pg.database);
      const rows = [];
      for (let i = 0; i < 4; i++)
        rows.push(
          await f.writer.create(
            f.cashier,
            randomUUID(),
            f.draftInput({
              items: [1, 2].map(() => ({
                sku_id: f.draftSku.id,
                unit_id: f.draftUnit.id,
                qty: '1.0000',
              })),
            }),
            f.context,
          ),
        );
      const financial = async () => {
        const state: Record<string, unknown> = {};
        const tables = (
          await sql<{ table_name: string }>`SELECT table_name FROM information_schema.tables
            WHERE table_schema='public' AND table_type='BASE TABLE'
              AND table_name ~ '(invoice|payment|cash|receivable|payable|ledger|reservation|balance|inventory_posting)'
            ORDER BY table_name`.execute(f.db)
        ).rows;
        expect(tables.map((row) => row.table_name)).toContain('inventory_ledger');
        for (const { table_name: name } of tables)
          state[name] = (
            await sql`SELECT to_jsonb(t) value FROM ${sql.table(name)} t ORDER BY to_jsonb(t)::text`.execute(
              f.db,
            )
          ).rows;
        return state;
      };
      const before = await financial();
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const port = (probe.address() as { port: number }).port;
      await new Promise<void>((done) => probe.close(() => done()));
      const host = 'manual-' + randomUUID() + '.localhost',
        origin = `http://${host}:${port}`,
        password = 'Sintetis-' + randomUUID();
      const config = { ...f.config, allowedOrigins: [origin] };
      const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
      await sql`UPDATE users SET password_hash=${hash},version_no=version_no+1 WHERE company_id=${f.company} AND id IN (${f.cashier.userId},${f.checker.userId})`.execute(
        f.db,
      );
      const checkerName = (
        await sql<{
          username: string;
        }>`SELECT username FROM users WHERE company_id=${f.company} AND id=${f.checker.userId}`.execute(
          f.db,
        )
      ).rows[0]!.username;
      await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by) VALUES(${randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
        f.db,
      );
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
      web.stdout?.on('data', (value) => {
        webLog += value;
      });
      web.stderr?.on('data', (value) => {
        webLog += value;
      });
      monitor = setInterval(() => {
        try {
          capacity('next-aktif', 0);
        } catch {
          web?.kill();
        }
      }, 10000);
      const deadline = Date.now() + 90000;
      while (true) {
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
      capacity('sebelum-chromium', 1);
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } }),
        page = await context.newPage();
      page.on('pageerror', (error) => proof.consoleErrors.push(error.message));
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.startsWith('/api/v1/'))
          proof.requests.push({
            method: response.request().method(),
            path,
            status: response.status(),
          });
      });
      const login = async (p: Page, username: string) => {
        await p.goto(origin + '/login');
        await p.locator('#username').fill(username);
        await p.locator('#password').fill(password);
        await p.locator('button[type="submit"]').click();
        await browserExpect(p).toHaveURL(/\/select-context$/, { timeout: 30000 });
        await p
          .locator('label')
          .filter({ hasText: 'Gudang Data contoh' })
          .filter({ hasText: 'Counter Data contoh' })
          .getByRole('radio')
          .check();
        await p.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
        await browserExpect(p).toHaveURL(origin + '/', { timeout: 30000 });
      };
      await login(page, f.cashier.userId);
      await page.getByRole('link', { name: 'Harga draf', exact: true }).click();
      await salesManualDiscountBrowserStory(
        f,
        rows,
        page,
        browser,
        login,
        checkerName,
        origin,
        output,
        proof,
      );
      expect(await financial()).toEqual(before);
      expect(proof.requests.some((r) => /\/master\//.test(r.path))).toBe(false);
      expect(proof.consoleErrors).toEqual([]);
      proof.cases.push(
        'Tidak ada permintaan Master/efek stok, minimum/allowance tidak berada di respons kasir.',
      );
      proof.result = 'PASS';
    } finally {
      if (monitor) clearInterval(monitor);
      await browser?.close();
      if (web && web.exitCode === null) {
        const ended = new Promise<void>((done) => web!.once('exit', () => done()));
        web.kill();
        await Promise.race([
          ended,
          new Promise<void>((_, reject) =>
            setTimeout(() => reject(Error('Next milik tes belum berhenti.')), 5000),
          ),
        ]);
      }
      await server?.app.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(
        join(output, 'sales-manual-discount-browser-proof.json'),
        JSON.stringify(proof, null, 2),
      );
      await writeFile(join(output, 'operations-web-output.txt'), webLog);
    }
  }, 240000);
});
