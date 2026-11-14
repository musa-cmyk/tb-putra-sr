import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { sql } from 'kysely';
import { chromium, expect as browserExpect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesDraftFixture } from '../helpers/sales-draft.fixture.js';
import { salesDraftHttp } from '../helpers/sales-draft-http.fixture.js';
import { BarcodeService } from '../../src/modules/reference-master/barcode.service.js';
import type { CartContext, CartOption } from '../../../operations-web/app/pos/cart-state.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL024: browser → API nyata → PostgreSQL', () => {
  it('save/edit/hold/resume, konflik, clear, keyboard, scope dan total', async () => {
    const pg = await local024Postgres();
    let server: Awaited<ReturnType<typeof salesDraftHttp>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const output = process.env.LOCAL024_OUTPUT!;
    const proof: {
      cases: string[];
      requests: { method: string; path: string; status: number }[];
      errors: string[];
      resources: unknown[];
      screenshots: string[];
      result: string;
      ownedClosed: boolean;
    } = {
      cases: [],
      requests: [],
      errors: [],
      resources: [],
      screenshots: [],
      result: 'FAIL',
      ownedClosed: false,
    };
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
    function capacity(phase: string, incrementalGiB: number) {
      const result = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;commit=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit}|ConvertTo-Json -Compress",
        ],
        { windowsHide: true, encoding: 'utf8', timeout: 15000 },
      );
      if (result.status !== 0) throw Error('Pengukuran kapasitas browser gagal.');
      const data = JSON.parse(result.stdout) as {
        available: number;
        commit: number;
        limit: number;
      };
      proof.resources.push({ phase, incrementalGiB, reserveGiB: 1, ...data });
      if (data.available < (incrementalGiB + 1) * 1024 ** 3 || data.commit / data.limit >= 0.9)
        throw Error('Kapasitas fase browser tidak cukup.');
    }
    try {
      const f = await salesDraftFixture(pg.database);
      const barcode = new BarcodeService(pg.database, f.audit, f.idempotency, f.outbox);
      await barcode.assignSku(f.actor, randomUUID(), f.draftSku.id, '00123', f.draftSku.version_no);
      const registered = await barcode.lookup(f.company, '00123');
      expect(registered).toMatchObject({ target_id: f.draftSku.id, association_state: 'CURRENT' });
      const u = (
        await sql<{
          id: string;
          revision_no: number;
        }>`SELECT id,revision_no FROM sku_units WHERE company_id=${f.company} AND sku_id=${f.draftSku.id} AND unit_id=${f.draftUnit.id} AND active AND deleted_at IS NULL`.execute(
          pg.database,
        )
      ).rows[0]!;
      const context: CartContext = {
        company_id: f.company,
        branch_id: f.branch,
        counter_id: f.counter,
        actor_id: f.actor.userId,
        session_id: f.actor.sessionId,
        session_epoch: f.actor.securityEpoch,
        stock_location_ids: [f.location],
        projection_key: 'LOCAL024-' + process.env.LOCAL024_RUN,
      };
      const option: CartOption = {
        option_id: u.id,
        company_id: f.company,
        branch_id: f.branch,
        sku_id: f.draftSku.id,
        sku: f.draftSku.sku,
        product_name: f.product.name,
        unit_id: f.draftUnit.id,
        unit_code: f.draftUnit.code,
        unit_scale: 4,
        sku_unit_revision: u.revision_no,
        conversion_to_base: '1.00000000',
        stock_location_id: f.location,
        location_name: 'Lokasi Data contoh',
        available_qty: '0.0000',
        barcode: registered.barcode,
        barcode_target: 'SKU',
        association_state: registered.association_state,
        active: true,
        sales_enabled: true,
      };
      server = await salesDraftHttp(f);
      const folder = join(output, 'browser');
      await mkdir(folder, { recursive: true });
      const entry = join(folder, 'entry.tsx');
      const component =
        './' +
        relative(folder, join(root, 'apps/operations-web/app/pos/draft-workspace.tsx')).replaceAll(
          '\\',
          '/',
        );
      await writeFile(
        entry,
        `import {createRoot} from 'react-dom/client';import {SalesDraftWorkspace} from ${JSON.stringify(component)};
const context=${JSON.stringify(context)},options=${JSON.stringify([option])};
async function request(path,method='GET',body,key,version){const headers={'Authorization':'Bearer '+window.__syntheticAccess,'X-Company-Id':context.company_id,'X-Branch-Id':context.branch_id,'X-Counter-Id':context.counter_id,'X-Warehouse-Id':${JSON.stringify(f.warehouse)}};if(key)headers['Idempotency-Key']=key;if(version)headers['If-Match']='"v'+version+'"';if(body)headers['Content-Type']='application/json';const response=await fetch('/api/v1/sales-orders'+path,{method,headers,cache:'no-store',credentials:'omit',...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Error(result.error.message+' ('+result.error.code+')');return result.data;}
const port={create:(body,key)=>request('','POST',body,key),update:(id,version,body,key)=>request('/'+id,'PATCH',body,key,version),read:id=>request('/'+id)};
createRoot(document.getElementById('root')).render(<SalesDraftWorkspace enabled context={context} options={options} port={port}/>);`,
      );
      const require = createRequire(import.meta.url),
        viteRequire = createRequire(createRequire(require.resolve('vitest')).resolve('vite'));
      const esbuild = viteRequire('esbuild') as { build: (options: unknown) => Promise<unknown> };
      await esbuild.build({
        absWorkingDir: root,
        entryPoints: [entry],
        bundle: true,
        minify: true,
        jsx: 'automatic',
        platform: 'browser',
        format: 'iife',
        nodePaths: [join(root, 'apps/operations-web/node_modules')],
        define: { 'process.env.NODE_ENV': '"production"' },
        outfile: join(folder, 'bundle.js'),
        logLevel: 'silent',
      });
      const html =
        '<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review DRAFT DEMO LOCAL024</title><link rel="stylesheet" href="/review/bundle.css"></head><body style="margin:0"><div id="root"></div><script src="/review/bundle.js"></script></body></html>';
      const fastify = server.app.getHttpAdapter().getInstance();
      fastify.get('/review', (_req, reply) =>
        reply.header('Cache-Control', 'no-store').type('text/html').send(html),
      );
      fastify.get('/review/bundle.js', async (_req, reply) =>
        reply.type('application/javascript').send(await readFile(join(folder, 'bundle.js'))),
      );
      fastify.get('/review/bundle.css', async (_req, reply) =>
        reply.type('text/css').send(await readFile(join(folder, 'bundle.css'))),
      );
      await server.app.listen(0, '127.0.0.1');
      const port = (server.app.getHttpServer().address() as { port: number }).port;
      capacity('api-siap-sebelum-chromium', 1);
      browser = await chromium.launch({ headless: true });
      const browserContext = await browser.newContext({ viewport: { width: 1024, height: 768 } });
      const page = await browserContext.newPage();
      // Token sintetis hanya memori browser; tidak masuk entry, screenshot, HTML, log atau trace.
      await page.addInitScript((value) => {
        Object.defineProperty(window, '__syntheticAccess', { value, configurable: true });
      }, server.token);
      page.on('pageerror', (error) => proof.errors.push(error.message));
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/'))
          proof.requests.push({
            method: response.request().method(),
            path: url.pathname,
            status: response.status(),
          });
      });
      await page.goto(`http://127.0.0.1:${port}/review`);
      await page.getByLabel('Barcode', { exact: true }).fill(' 00123 ');
      await page.getByLabel('Barcode', { exact: true }).press('Enter');
      await browserExpect(
        page.getByRole('button', { name: 'Simpan draf', exact: true }),
      ).toBeEnabled();
      await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
      await browserExpect(page.getByTestId('draft-version')).toHaveText('1');
      const id = await page.getByTestId('draft-id').textContent();
      expect(id).toBeTruthy();
      const saved = await f.reader.detail(f.actor, id!);
      expect(saved).toMatchObject({
        subtotal: '10.01',
        tax_total: '1.00',
        rounding_adjustment: '-0.01',
        grand_total: '11.00',
      });
      proof.cases.push(
        'scan barcode canonical dengan nol depan → POST 201 → nominal DB → total layar',
      );
      for (const width of [1024, 820, 360]) {
        await page.setViewportSize({ width, height: 768 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        const path = join(folder, 'saved-' + width + '.png');
        await page.screenshot({ path, fullPage: true });
        proof.screenshots.push(path);
      }
      capacity('chromium-aktif-setelah-axe', 0);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.getByLabel('Jumlah baris 1', { exact: true }).fill('2,5');
      await page.getByRole('button', { name: 'Hold dan tutup', exact: true }).click();
      await browserExpect(page.getByTestId('draft-version')).toHaveText('2');
      expect((await f.reader.detail(f.actor, id!)).items[0]?.qty).toBe('2.5000');
      await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).click();
      await browserExpect(page.getByLabel('Jumlah baris 1', { exact: true })).toHaveValue('2.5000');
      expect(await page.getByTestId('draft-id').textContent()).toBe(id);
      expect((await f.reader.detail(f.actor, id!)).items[0]?.id).toBe(saved.items[0]?.id);
      proof.cases.push(
        'edit jumlah pecahan → PATCH 200 → hold/tutup → GET/resume UUID, nomor, versi dan line sama',
      );
      await f.writer.update(
        f.actor,
        randomUUID(),
        id!,
        2,
        { fulfillment_type: 'DELIVERY' },
        f.context,
      );
      await page.getByLabel('Jumlah baris 1', { exact: true }).fill('3');
      await page.getByRole('button', { name: 'Simpan draf', exact: true }).click();
      await browserExpect(page.getByRole('alert')).toContainText('VERSION_CONFLICT');
      await browserExpect(page.getByLabel('Jumlah baris 1', { exact: true })).toHaveValue('3');
      expect((await f.reader.detail(f.actor, id!)).version_no).toBe(3);
      proof.cases.push('stale ETag → 409, perubahan layar dipertahankan, versi DB tidak ditimpa');
      page.once('dialog', (dialog) => void dialog.accept());
      await page.getByRole('button', { name: 'Buka draf tersimpan', exact: true }).click();
      await browserExpect(page.getByTestId('draft-version')).toHaveText('3');
      page.once('dialog', (dialog) => void dialog.dismiss());
      await page.getByRole('button', { name: 'Kosongkan keranjang', exact: true }).click();
      await browserExpect(page.getByLabel('Jumlah baris 1', { exact: true })).toBeVisible();
      page.once('dialog', (dialog) => void dialog.accept());
      await page.getByRole('button', { name: 'Kosongkan keranjang', exact: true }).click();
      await browserExpect(
        page.getByRole('button', { name: 'Simpan draf', exact: true }),
      ).toBeDisabled();
      expect((await f.reader.detail(f.actor, id!)).items).toHaveLength(1);
      proof.cases.push('clear membutuhkan konfirmasi dan tidak menghapus draf server');
      for (const name of ['Confirm belum tersedia', 'Bayar belum tersedia', 'POST belum tersedia'])
        await browserExpect(page.getByRole('button', { name, exact: true })).toBeDisabled();
      for (const command of ['confirm', 'post'])
        expect(
          (
            await server.app.inject({
              method: 'POST',
              url: '/api/v1/sales-orders/' + id + '/' + command,
              headers: server.headers,
            })
          ).statusCode,
        ).toBe(404);
      const deny = await server.app.inject({
        method: 'POST',
        url: '/api/v1/sales-orders',
        headers: {
          ...server.headers,
          'idempotency-key': randomUUID(),
          'x-company-id': randomUUID(),
        },
        payload: f.draftInput(),
      });
      expect(deny.statusCode).toBe(403);
      const missingCas = await server.app.inject({
        method: 'PATCH',
        url: '/api/v1/sales-orders/' + id,
        headers: { ...server.headers, 'idempotency-key': randomUUID() },
        payload: { fulfillment_type: 'PICKUP' },
      });
      expect(missingCas.statusCode).toBe(422);
      proof.cases.push(
        'HTTP scope salah dan If-Match hilang ditolak; endpoint transaksi final tertutup',
      );
      expect(proof.errors).toEqual([]);
      expect(proof.requests.some((r) => r.method === 'POST' && r.status === 201)).toBe(true);
      expect(proof.requests.some((r) => r.method === 'PATCH' && r.status === 200)).toBe(true);
      expect(proof.requests.some((r) => r.status === 409)).toBe(true);
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE company_id=${f.company}`.execute(
            pg.database,
          )
        ).rows,
      ).toHaveLength(0);
      proof.result = 'PASS';
    } finally {
      await browser?.close();
      await server?.app.close();
      await pg.close();
      proof.ownedClosed = true;
      await writeFile(join(output, 'browser-proof.json'), JSON.stringify(proof, null, 2));
    }
  }, 120000);
});
