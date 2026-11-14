import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium, expect as browserExpect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { hashPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import { describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOnlyFixture, salesOnlyAlternate } from '../helpers/sales-only.fixture.js';
import { verifyPosContextNavigation } from '../helpers/pos-context-browser.js';
import {
  verifyPosAcceptance,
  verifyPosStockWarning,
  verifyPosRepeatedScan,
} from '../helpers/pos-acceptance-browser.js';
import { setSalesAcceptanceAlias } from '../helpers/sales-acceptance.fixture.js';
import { salesDraftHttp } from '../helpers/sales-draft-http.fixture.js';
import { BarcodeService } from '../../src/modules/reference-master/barcode.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('L024-LKP Operations nyata', () => {
  it('kasir Sales-only login, lookup, scan, save, hold, resume dan akses negatif', async () => {
    const root = process.cwd(),
      output = process.env.LOCAL024_OUTPUT!;
    const copy = JSON.parse(
      await readFile(join(root, '.local/pos-operations-build-current.json'), 'utf8'),
    ) as { app: string; mode: string };
    if (
      !resolve(copy.app).startsWith(resolve(root, '.local/pos-operations-build') + '\\') ||
      copy.mode !== 'development'
    )
      throw Error('Salinan Operations uji tidak sah.');
    const proof = {
      result: 'FAIL',
      mode: 'real-next-development',
      cases: [] as string[],
      requests: [] as { method: string; path: string; status: number }[],
      axe: [] as unknown[],
      resources: [] as unknown[],
      screenshots: [] as string[],
      ownedClosed: false,
    };
    function capacity(phase: string, incrementalGiB: number) {
      const measured = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;commit=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      if (measured.status !== 0) throw Error('Pengukuran kapasitas gagal.');
      const data = JSON.parse(measured.stdout) as {
        available: number;
        commit: number;
        limit: number;
      };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...data });
      if (data.available < (incrementalGiB + 1) * 1024 ** 3 || data.commit / data.limit >= 0.9)
        throw Error('Kapasitas browser tidak cukup.');
    }
    let pg: Awaited<ReturnType<typeof local024Postgres>> | undefined,
      server: Awaited<ReturnType<typeof salesDraftHttp>> | undefined,
      web: ChildProcess | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let monitor: ReturnType<typeof setInterval> | undefined,
      webLog = '';
    try {
      capacity('sebelum-fixture', 1);
      pg = await local024Postgres();
      const f = await salesOnlyFixture(pg.database);
      const stockFocus = process.env.LOCAL024_BROWSER_FOCUS === 'acceptance-stock';
      const linesFocus = process.env.LOCAL024_BROWSER_FOCUS === 'acceptance-lines';
      const acceptanceFocus =
        process.env.LOCAL024_BROWSER_FOCUS === 'acceptance' || stockFocus || linesFocus;
      if (acceptanceFocus) await setSalesAcceptanceAlias(f);
      const productName = f.product.name;
      if (typeof productName !== 'string') throw Error('Nama produk fixture tidak sah.');
      const probe = createServer();
      await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done));
      const port = (probe.address() as { port: number }).port;
      await new Promise<void>((done) => probe.close(() => done()));
      const host = 'pos-' + randomUUID() + '.localhost',
        origin = `http://${host}:${port}`;
      const password = 'Sintetis-' + randomUUID(),
        config = { ...f.config, allowedOrigins: [origin] };

      const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
      await sql`UPDATE users SET password_hash=${hash},version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.cashier.userId}`.execute(
        pg.database,
      );
      await sql`INSERT INTO company_hostnames(id,company_id,hostname,site_type,hostname_type,is_primary,verification_status,verification_method,verified_at,created_by) VALUES(${randomUUID()},${f.company},${host},'OPERATIONS','PRIMARY',true,'VERIFIED','STAGING_SYSTEM',now(),${f.actor.userId})`.execute(
        pg.database,
      );
      await new BarcodeService(pg.database, f.audit, f.idempotency, f.outbox).assignSku(
        f.actor,
        randomUUID(),
        f.draftSku.id,
        '00123',
        f.draftSku.version_no,
      );
      const contextFocus = process.env.LOCAL024_BROWSER_FOCUS === 'context';
      const alternate = contextFocus || acceptanceFocus ? null : await salesOnlyAlternate(f);
      await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${randomUUID()},${f.company},${f.branch},'LKP-SWITCH','Gudang pindah sintetis','{}',${f.actor.userId})`.execute(
        pg.database,
      );
      server = await salesDraftHttp({ ...f, actor: f.cashier, config });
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
        webLog += v;
      });
      web.stderr?.on('data', (v) => {
        webLog += v;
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
      const browserContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await browserContext.newPage();
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (path.startsWith('/api/v1/'))
          proof.requests.push({
            method: response.request().method(),
            path,
            status: response.status(),
          });
      });
      await page.goto(origin + '/login');
      await page.locator('#username').fill(f.cashier.userId);
      await page.locator('#password').fill(password);
      await page.locator('button[type="submit"]').click();
      await browserExpect(page).toHaveURL(/\/select-context$/, { timeout: 30000 });
      await page.getByRole('radio').filter({ visible: true }).all();
      await page
        .locator('label')
        .filter({ hasText: 'Gudang Data contoh' })
        .filter({ hasText: 'Counter Data contoh' })
        .getByRole('radio')
        .check();
      await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
      await browserExpect(page).toHaveURL(origin + '/', { timeout: 30000 });
      const lookupResponse = page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/v1/pos/items' && r.status() === 200,
      );
      await page.getByRole('link', { name: 'Kasir', exact: true }).click();
      const projection = (
        (await (await lookupResponse).json()) as {
          data: { items: { option_id: string; unit_id: string }[] };
        }
      ).data;
      if (acceptanceFocus) {
        await browserExpect(
          page.getByRole('heading', { name: 'Draf penjualan DEMO' }),
        ).toBeVisible();
        if (stockFocus) await verifyPosStockWarning(page, f, output, proof);
        else if (linesFocus) await verifyPosRepeatedScan(page, f, output, proof);
        else await verifyPosAcceptance(page, f, output, proof);
        proof.result = 'PASS';
        return;
      }
      if (contextFocus) {
        await browserExpect(
          page.getByRole('heading', { name: 'Draf penjualan DEMO' }),
        ).toBeVisible();
        await verifyPosContextNavigation(
          page,
          f,
          origin,
          output,
          proof,
          projection.items.find((row) => row.unit_id === f.draftUnit.id)!.option_id,
        );
        proof.result = 'PASS';
        return;
      }
      if (!alternate) throw Error('Fixture alternate tidak tersedia.');
      for (const hidden of [
        'minimum_price',
        'average_cost',
        'approval',
        'price_list_id',
        'balance_version',
        'known_stock',
      ])
        expect(JSON.stringify(projection)).not.toContain(hidden);
      await browserExpect(page.getByRole('heading', { name: 'Draf penjualan DEMO' })).toBeVisible();
      await browserExpect(page.getByRole('table', { name: 'Hasil lookup barang' })).toContainText(
        '10.01',
      );
      proof.cases.push(
        'Login dan konteks canonical; lookup Sales-only tidak membuka sumber privat.',
      );
      for (const path of [
        '/api/v1/master/skus/' + f.draftSku.id,
        '/api/v1/price-lists',
        '/api/v1/stock-balances',
      ]) {
        const response = await server.app.inject({
          method: 'GET',
          url: path,
          headers: server.headers,
        });
        expect(response.statusCode).toBe(403);
      }
      proof.cases.push(
        'Master SKU, daftar harga dan Inventory tetap HTTP 403 untuk persona kasir.',
      );
      await page
        .getByLabel('Barang dan satuan')
        .selectOption(projection.items.find((row) => row.unit_id === alternate.id)!.option_id);
      await page.getByRole('button', { name: 'Tambah barang', exact: true }).click();
      const unavailableBefore = await f.counts();
      const unavailable = page.waitForResponse(
        (r) =>
          r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/sales-orders',
      );
      await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
      const unavailableResponse = await unavailable;
      expect(unavailableResponse.status()).toBe(409);
      expect(await f.counts()).toEqual(unavailableBefore);
      const publicError = await unavailableResponse.text();
      for (const hidden of ['minimum_price', 'average_cost', 'price_list_id'])
        expect(publicError).not.toContain(hidden);
      page.once('dialog', (dialog) => {
        void dialog.accept();
      });
      await page.getByRole('button', { name: 'Kosongkan keranjang', exact: true }).click();
      proof.cases.push(
        'Harga unavailable tetap null; simpan ditolak 409 tanpa data parsial atau sumber privat.',
      );
      const searchResponse = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/v1/pos/items' &&
          new URL(r.url()).searchParams.get('search') === 'DRAFT-MTR',
      );
      await page.getByLabel('Cari nama, SKU atau alias produk').fill('DRAFT-MTR');
      await page.getByRole('button', { name: 'Cari barang', exact: true }).click();
      expect((await searchResponse).status()).toBe(200);
      await page.getByLabel('Barcode', { exact: true }).fill(' 00123 ');
      await page.getByLabel('Jumlah barang', { exact: true }).fill('2,5');
      const scan = page.waitForResponse(
        (r) => new URL(r.url()).searchParams.get('barcode') === '00123',
      );
      await page.getByRole('button', { name: 'Scan barang', exact: true }).click();
      expect((await scan).status()).toBe(200);
      await page
        .getByRole('region', { name: 'Pilih satuan barcode' })
        .getByRole('button', { name: productName + ' ' + f.draftUnit.code, exact: true })
        .click();
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveValue('2.5000');
      const before = await f.counts();
      const saved = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/v1/sales-orders' && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
      const response = await saved;
      expect(response.status()).toBe(201);
      const receipt = (
        (await response.json()) as {
          data: {
            id: string;
            document_no: string;
            version_no: number;
          };
        }
      ).data;
      expect(receipt.version_no).toBe(1);
      await browserExpect(
        page.getByRole('heading', { name: receipt.document_no, exact: true }),
      ).toBeVisible();
      await page.getByLabel('Jumlah baris 1').fill('3,25');
      const held = page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname.endsWith(receipt.id),
      );
      await page.getByRole('button', { name: 'Hold dan tutup', exact: true }).click();
      const hold = ((await (await held).json()) as { data: typeof receipt }).data;
      expect(hold).toMatchObject({
        id: receipt.id,
        document_no: receipt.document_no,
        version_no: 2,
      });
      await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).click();
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveValue('3.2500');
      const stored = await f.reader.detail(f.cashier, receipt.id);
      const boundSearch = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/v1/pos/items' &&
          new URL(r.url()).searchParams.get('search') === 'DRAFT-MTR' &&
          new URL(r.url()).searchParams.get('order_id') === receipt.id,
      );
      await page.getByRole('button', { name: 'Cari barang', exact: true }).click();
      expect(
        ((await (await boundSearch).json()) as { data: { data_as_of: string } }).data.data_as_of,
      ).toBe(stored.order_at);
      const after = await f.counts();
      for (const table of ['inventory_ledger', 'inventory_postings', 'stock_reservations'])
        expect(after.find((r) => r.table === table)).toEqual(before.find((r) => r.table === table));
      proof.cases.push(
        'Search dan barcode trim-only HTTP nyata; jumlah pecahan, save/hold/resume UUID/nomor sama; tanpa reservasi/ledger stok.',
      );
      for (const width of [1280, 768, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const axe = await new AxeBuilder({ page }).analyze();
        proof.axe.push({
          width,
          violations: axe.violations.map((v) => ({
            id: v.id,
            nodes: v.nodes.map((n) => n.target),
          })),
        });
        expect(axe.violations).toEqual([]);
        const name = `operations-pos-${width}.png`;
        await page.screenshot({ path: join(output, name), fullPage: true });
        proof.screenshots.push(name);
      }
      proof.cases.push('Operations nyata pada desktop/tablet/mobile; Axe tanpa pelanggaran.');
      await sql`UPDATE product_skus SET active=false,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
        pg.database,
      );
      const changed = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/v1/pos/items' &&
          new URL(r.url()).searchParams.get('search') === 'DRAFT-MTR',
      );
      await page.getByRole('button', { name: 'Cari barang', exact: true }).click();
      expect((await changed).status()).toBe(200);
      await browserExpect(page.getByLabel('Barang dan satuan').locator('option')).toHaveCount(0);
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveValue('3.2500');
      await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).click();
      await browserExpect(page.getByRole('table', { name: 'Isi draf tersimpan' })).toContainText(
        '3.2500',
      );
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveCount(0);
      await sql`UPDATE product_skus SET active=true,version_no=version_no+1 WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
        pg.database,
      );
      await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).click();
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveValue('3.2500');
      proof.cases.push(
        'Barang nonaktif hanya tampil sebagai histori; editor menunggu sumber canonical yang sah.',
      );
      await page.goto(origin + '/select-context');
      await page
        .locator('label')
        .filter({ hasText: 'Gudang pindah sintetis' })
        .filter({ hasText: 'Tanpa counter' })
        .getByRole('radio')
        .check();
      await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
      await browserExpect(page).toHaveURL(origin + '/');
      await page.goto(origin + '/pos');
      await browserExpect(page.getByRole('link', { name: 'Pilih konteks kerja' })).toBeVisible();
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveCount(0);
      await page.getByRole('link', { name: 'Pilih konteks kerja' }).click();
      await page
        .locator('label')
        .filter({ hasText: 'Gudang Data contoh' })
        .filter({ hasText: 'Counter Data contoh' })
        .getByRole('radio')
        .check();
      await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
      await browserExpect(page).toHaveURL(origin + '/');
      await page.getByRole('link', { name: 'Kasir', exact: true }).click();
      await browserExpect(page.getByRole('heading', { name: 'Draf penjualan DEMO' })).toBeVisible();
      await browserExpect(page.getByLabel('Jumlah baris 1')).toHaveCount(0);
      proof.cases.push(
        'Pergantian konteks menutup editor dan tidak membawa keranjang/sumber sesi lama.',
      );
      await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Pengujian LOCAL024' WHERE company_id=${f.company} AND user_id=${f.cashier.userId} AND revoked_at IS NULL`.execute(
        pg.database,
      );
      await page.getByRole('button', { name: 'Cari barang', exact: true }).click();
      await browserExpect(page.getByRole('heading', { name: 'Draf penjualan DEMO' })).toHaveCount(
        0,
        { timeout: 15000 },
      );
      proof.cases.push('Sesi dicabut: proyeksi dan keranjang disingkirkan setelah server menolak.');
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
            setTimeout(() => reject(Error('Next milik runner belum berhenti.')), 5000),
          ),
        ]);
      }
      await server?.app.close();
      await pg?.close();
      proof.ownedClosed = true;
      await writeFile(join(output, 'operations-pos-proof.json'), JSON.stringify(proof, null, 2));
      await writeFile(join(output, 'operations-web-output.txt'), webLog);
    }
  }, 240000);
});
