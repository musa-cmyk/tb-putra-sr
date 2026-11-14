/* global window, document, XMLHttpRequest */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanEnvironment, browserEnvironment } from './verify-local.mjs';

// Bukti browser editor memori, bukan runner Sales/DB/approval/finance.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const viteRequire = createRequire(createRequire(require.resolve('vitest')).resolve('vite'));
const { build } = viteRequire('esbuild');
const folder = path.join(
  root,
  '.local',
  'local024-cart-preview',
  new Date().toISOString().replace(/[:.]/g, '-'),
);
fs.mkdirSync(folder, { recursive: true });
const evidence = {
  classification: 'SYNTHETIC_TEMPORARY_CART_BROWSER_ONLY',
  source_sha256: {},
  cases: [],
  capacities: [],
  screenshots: [],
  unexpected_requests: [],
  page_errors: [],
  io: null,
  api: 'NOT_IMPLEMENTED_NOT_TESTED',
  database: 'NOT_USED',
  canonical_save_hold: 'BLOCKED_TOTALS_CONTRACT',
  result: 'FAIL',
};
const entry = path.join(folder, 'entry.tsx');
const relative = (file) =>
  './' + path.relative(folder, path.join(root, file)).replaceAll('\\', '/');
fs.writeFileSync(
  entry,
  `import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TemporaryCartEditor } from ${JSON.stringify(relative('apps/operations-web/app/pos/cart-editor.tsx'))};
import { cartFixtureContext as context, cartFixtureOption as option, cartFixtureId as id } from ${JSON.stringify(relative('apps/operations-web/test/helpers/pos-cart-fixture.ts'))};
const options = [option,
{...option,option_id:id(20),sku_id:id(21),product_name:'Semen contoh',sku:'DEMO-SEMEN',unit_code:'ZAK',unit_scale:0,barcode:'00456',barcode_target:'SKU'},
{...option,option_id:id(22),sku_id:id(21),unit_id:id(23),product_name:'Semen contoh',sku:'DEMO-SEMEN',unit_code:'PAK',unit_scale:0,conversion_to_base:'2.00000000',barcode:'00456',barcode_target:'SKU'}];
function Review() { const [epoch,setEpoch]=useState(1),[closed,setClosed]=useState(false);return <><header><p>Review komponen dengan data sintetis. Tidak ada akun, server atau database.</p><button onClick={()=>setEpoch(e=>e+1)}>Mulai sesi contoh baru</button> <button onClick={()=>setClosed(true)}>Tutup editor contoh</button></header><TemporaryCartEditor mode={closed?'disabled':'synthetic-review'} context={{...context,session_epoch:epoch}} options={options}/></>; }
createRoot(document.getElementById('root')!).render(<Review/>);
`,
);
for (const file of [
  'apps/operations-web/app/pos/cart-state.ts',
  'apps/operations-web/app/pos/cart-editor.tsx',
  'apps/operations-web/app/pos/cart-editor.module.css',
  'apps/operations-web/test/helpers/pos-cart-fixture.ts',
])
  evidence.source_sha256[file] = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(root, file)))
    .digest('hex');
await build({
  absWorkingDir: root,
  entryPoints: [entry],
  bundle: true,
  minify: true,
  jsx: 'automatic',
  platform: 'browser',
  format: 'iife',
  nodePaths: [path.join(root, 'apps/operations-web/node_modules')],
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: path.join(folder, 'bundle.js'),
  logLevel: 'silent',
});
const script = fs
  .readFileSync(path.join(folder, 'bundle.js'), 'utf8')
  .replaceAll('</script', '<\\/script');
const css = fs.readFileSync(path.join(folder, 'bundle.css'), 'utf8');
const target = path.join(folder, 'review.html');
fs.writeFileSync(
  target,
  `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'"><title>Review keranjang sementara sintetis</title><style>body{margin:0;background:#f4f7f8}header{padding:1rem;font:1rem/1.5 system-ui;color:#172c35}header button{font:inherit;min-height:44px}main{min-width:0}${css}</style></head><body><main id="root"></main><script>${script}</script></body></html>`,
);
evidence.preview = path.relative(root, target);
evidence.preview_sha256 = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
function capacity() {
  if (process.platform !== 'win32')
    throw new Error('Runner ini memerlukan guard Windows lokal; tidak dijalankan dalam CI.');
  const sample = JSON.parse(
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop; [pscustomobject]@{at=[DateTime]::UtcNow.ToString('o');availableBytes=$mem.AvailableBytes;commitPercent=$mem.PercentCommittedBytesInUse;diskC=[IO.DriveInfo]::new('C:\\').AvailableFreeSpace;diskD=[IO.DriveInfo]::new('D:\\').AvailableFreeSpace} | ConvertTo-Json -Compress",
      ],
      { encoding: 'utf8', windowsHide: true },
    ),
  );
  evidence.capacities.push(sample);
  assert(
    Number.isFinite(sample.availableBytes) && sample.availableBytes >= 6 * 1024 ** 3,
    'RAM Available harus >=6 GiB',
  );
  assert(sample.commitPercent < 90, 'Commit memory harus <90%');
  assert(
    sample.diskC >= 12 * 1024 ** 3 && sample.diskD >= 10 * 1024 ** 3,
    'Headroom disk belum cukup',
  );
}
const env = browserEnvironment(cleanEnvironment());
const { chromium } = await import('@playwright/test');
const { default: AxeBuilder } = await import('@axe-core/playwright');
let browser;
try {
  capacity();
  browser = await chromium.launch({ headless: true, env });
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  await context.addInitScript(() => {
    window.__cartIO = { fetch: 0, xhr: 0, websocket: 0, storage: 0 };
    window.fetch = () => {
      window.__cartIO.fetch++;
      throw new Error('Request tidak diizinkan pada review offline');
    };
    XMLHttpRequest.prototype.open = () => {
      window.__cartIO.xhr++;
      throw new Error('XHR tidak diizinkan');
    };
    window.WebSocket = class {
      constructor() {
        window.__cartIO.websocket++;
        throw new Error('WebSocket tidak diizinkan');
      }
    };
    for (const method of ['getItem', 'setItem', 'removeItem', 'clear'])
      Storage.prototype[method] = () => {
        window.__cartIO.storage++;
        throw new Error('Storage tidak diizinkan');
      };
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => evidence.page_errors.push(error.message));
  await page.route(/^https?:/, async (route) => {
    evidence.unexpected_requests.push(route.request().url());
    await route.abort();
  });
  await page.goto(pathToFileURL(target).href);
  await page.getByLabel('Scan barcode').waitFor();
  const pass = (name) => evidence.cases.push({ name, result: 'PASS' });
  assert(await page.getByRole('button', { name: 'Simpan / Hold belum tersedia' }).isDisabled());
  assert(
    await page.getByRole('button', { name: 'Konfirmasi / Bayar belum tersedia' }).isDisabled(),
  );
  assert(await page.getByText('Total akhir belum tersedia', { exact: true }).isVisible());
  pass('Aksi bisnis tertutup dan tidak ada total palsu');
  await page.getByLabel('Scan barcode').fill(' 00123 ');
  await page.getByLabel('Scan barcode').press('Enter');
  await page.getByLabel('Scan barcode').fill('00123');
  await page.getByLabel('Scan barcode').press('Enter');
  assert.equal(await page.getByLabel('Jumlah Kabel contoh, baris 1').inputValue(), '2.0000');
  assert(
    await page.getByLabel('Scan barcode').evaluate((element) => element === document.activeElement),
  );
  pass('Scan keyboard/nol depan/ref baris/fokus');
  await page.getByLabel('Scan barcode').fill('123');
  await page.getByLabel('Scan barcode').press('Enter');
  assert(await page.getByRole('alert').isVisible());
  assert.equal(await page.getByLabel('Jumlah Kabel contoh, baris 1').inputValue(), '2.0000');
  pass('Barcode yang berbeda tidak dipaksakan menjadi alias');
  await page.getByLabel('Jumlah Kabel contoh, baris 1').fill('-1');
  await page.getByRole('button', { name: 'Terapkan jumlah baris 1' }).click();
  assert.equal(await page.getByLabel('Jumlah Kabel contoh, baris 1').inputValue(), '-1');
  await page.getByLabel('Jumlah Kabel contoh, baris 1').fill('4,25');
  await page.getByRole('button', { name: 'Terapkan jumlah baris 1' }).click();
  assert.equal(await page.getByLabel('Jumlah Kabel contoh, baris 1').inputValue(), '4.2500');
  assert(
    await page
      .getByText('Stok saat ini tidak cukup. Keranjang ini tidak memesan barang.')
      .isVisible(),
  );
  pass('Galat qty pulih exact; warning tidak menjadi reservasi');
  await page.getByLabel('Scan barcode').fill('00456');
  await page.getByLabel('Scan barcode').press('Enter');
  assert(await page.getByRole('group', { name: 'Pilih satuan dan lokasi' }).isVisible());
  await page.getByRole('button', { name: 'Semen contoh · PAK · Gudang contoh' }).click();
  assert.equal(await page.getByLabel('Jumlah Semen contoh, baris 2').inputValue(), '1.0000');
  pass('Pilihan satuan eksplisit sebelum menambah line');
  for (const width of [360, 820, 1024]) {
    capacity();
    await page.setViewportSize({ width, height: 768 });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      'Overflow horizontal',
    );
    const axe = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(
      axe.violations.map((violation) => ({ id: violation.id, impact: violation.impact })),
      [],
    );
    const screenshot = path.join(folder, `cart-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    evidence.screenshots.push(path.relative(root, screenshot));
  }
  pass('Layout360/820/1024 dan tiga Axe tanpa pelanggaran');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Kosongkan keranjang' }).click();
  assert(await page.getByLabel('Jumlah Kabel contoh, baris 1').isVisible());
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Kosongkan keranjang' }).click();
  assert.equal(
    await page.getByRole('list', { name: 'Baris keranjang sementara' }).locator('li').count(),
    0,
  );
  pass('Clear dengan konfirmasi; batal mempertahankan cart');
  await page.getByLabel('Scan barcode').fill('00123');
  await page.getByLabel('Scan barcode').press('Enter');
  await page.getByRole('button', { name: 'Mulai sesi contoh baru' }).click();
  assert.equal(
    await page.getByRole('list', { name: 'Baris keranjang sementara' }).locator('li').count(),
    0,
  );
  await page.getByRole('button', { name: 'Tutup editor contoh' }).click();
  assert(
    await page.getByText('Editor belum tersedia. Tidak ada transaksi yang dibuat.').isVisible(),
  );
  pass('Context baru membuang cart; default tertutup');
  evidence.io = await page.evaluate(() => window.__cartIO);
  assert.deepEqual(evidence.io, { fetch: 0, xhr: 0, websocket: 0, storage: 0 });
  assert.deepEqual(evidence.unexpected_requests, []);
  assert.deepEqual(evidence.page_errors, []);
  pass('Nol request/storage/page error; tidak ada API/DB');
  capacity();
  evidence.result = 'PASS_TEMPORARY_CART_ONLY';
} catch (error) {
  evidence.error = error.message;
  throw error;
} finally {
  await browser?.close();
  evidence.browser_closed = true;
  evidence.finished_at = new Date().toISOString();
  fs.writeFileSync(path.join(folder, 'evidence.json'), JSON.stringify(evidence, null, 2));
  fs.writeFileSync(
    path.join(root, '.local/local024-cart-browser-current.json'),
    JSON.stringify(
      {
        folder: path.relative(root, folder),
        result: evidence.result,
        preview: evidence.preview,
        cases: evidence.cases.length,
      },
      null,
      2,
    ),
  );
  process.stdout.write(
    JSON.stringify({
      result: evidence.result,
      cases: evidence.cases.length,
      folder: path.relative(root, folder),
      browser_closed: true,
    }) + '\n',
  );
}
