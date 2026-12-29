#!/usr/bin/env node
// CATALOG-BRAND-01 (Owner request 2026-12-29): fills the public catalog of the online demo with the
// sample goods that have a photo and with branded sample goods. The Owner starts it from the laptop
// with infra/demo/isi-katalog-demo.ps1, which talks to the online demo (DEMO_API_BASE); inside a
// demo container it uses the container's own API.
// Everything goes through the same API, permissions and audit as the app. Nothing is deleted. What
// exists is left alone, so a rerun continues where a stopped run ended and never shows again a
// product that the Owner has hidden. Passwords come from the container and are never printed.
import { client, stepKey } from './http.mjs';
import { PRODUCTS, pages } from './catalog.mjs';
import { BRANDS, EXTRA_CATEGORIES, EXTRA_UNITS, SAMPLE_NOTE } from './katalog-merek.mjs';

const env = process.env;
const log = (message) => process.stdout.write(`Isi katalog: ${message}\n`);
const stop = (message) => {
  process.stderr.write(`Isi katalog: ${message}\n`);
  process.exit(1);
};
if ((env.APP_ENV ?? 'staging') !== 'staging') stop('hanya untuk demo (APP_ENV harus staging)');
const host = (env.DEMO_HOSTNAME ?? env.RENDER_EXTERNAL_HOSTNAME ?? '').toLowerCase();
if (!host) stop('DEMO_HOSTNAME belum diisi');
if (!env.BOOTSTRAP_ADMIN_PASSWORD || !env.DEMO_ACCOUNT_PASSWORD)
  stop('BOOTSTRAP_ADMIN_PASSWORD dan DEMO_ACCOUNT_PASSWORD harus ada di file rahasia');

const base = env.DEMO_API_BASE ?? `http://127.0.0.1:${env.DEMO_API_PORT ?? '4000'}`;
// A password may only travel to the demo itself, encrypted.
if (env.DEMO_API_BASE && base !== `https://${host}`)
  stop('DEMO_API_BASE harus https:// ditambah DEMO_HOSTNAME');
const api = client({ base, host });
const key = (...parts) => stepKey('isi-katalog', ...parts.map(String));

async function run() {
  // Gudang keeps the product data; admin (Pemilik) decides what the public sees.
  const gudang = await api.login('gudang', env.DEMO_ACCOUNT_PASSWORD, 'katalog-gudang');
  api.useCompany((await api.get(gudang, '/api/v1/me/contexts')).companies[0].id);
  const admin = await api.login('admin', env.BOOTSTRAP_ADMIN_PASSWORD, 'katalog-admin');

  const byCode = async (path) =>
    new Map((await pages(api, gudang, path)).map((row) => [row.code, row]));
  const ensure = async (known, path, body) => {
    if (!known.has(body.code))
      known.set(body.code, await api.post(gudang, path, body, { key: key(path, body.code) }));
    return known.get(body.code);
  };
  const units = await byCode('/api/v1/master/units');
  for (const [code, name, dimension, scale] of EXTRA_UNITS)
    await ensure(units, '/api/v1/master/units', { code, name, dimension, decimal_scale: scale });
  const categories = await byCode('/api/v1/master/categories');
  for (const [code, name] of EXTRA_CATEGORIES)
    await ensure(categories, '/api/v1/master/categories', { code, name, parent_id: null });
  const brands = await byCode('/api/v1/master/brands');
  for (const [code, name] of BRANDS) await ensure(brands, '/api/v1/master/brands', { code, name });
  log(`merek ${BRANDS.length}, kategori tambahan ${EXTRA_CATEGORIES.length}`);

  const products = await byCode('/api/v1/master/products');
  let made = 0;
  let shown = 0;
  for (const [brandCode, , goods] of BRANDS)
    for (const [code, name, category, unit] of goods) {
      if (!products.has(code)) made += 1;
      const product = await ensure(products, '/api/v1/master/products', {
        code,
        name,
        category_id: categories.get(category).id,
        brand_id: brands.get(brandCode).id,
      });
      const path = `/api/v1/products/${product.id}/publication`;
      let state = await api.get(admin, path);
      if (!state.skus.length) {
        await api.post(
          gudang,
          `/api/v1/master/products/${product.id}/skus`,
          {
            sku: code,
            base_unit_id: units.get(unit).id,
            purchase_enabled: true,
            sales_enabled: true,
          },
          { key: key('sku', code) },
        );
        state = await api.get(admin, path);
      }
      // A page address means it was shown before: whatever the Owner did since then stays.
      if (state.public_enabled || state.public_slug) continue;
      const page = {
        public_slug: name
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, '-')
          .replace(/^-+|-+$/gu, ''),
        public_description: SAMPLE_NOTE,
        // After the goods with a photo, which look better on the front page.
        public_sort_order: 10,
      };
      for (const sku of state.skus.filter((row) => !row.public_enabled))
        await api.post(
          admin,
          `/api/v1/skus/${sku.id}/publication/publish`,
          { expected_version: sku.version_no, parent_candidate: page },
          { key: key('sku-tampil', code, sku.version_no), version: sku.version_no },
        );
      await api.post(
        admin,
        `${path}/publish`,
        {
          ...page,
          expected_version: state.version_no,
        },
        { key: key('tampil', code, state.version_no), version: state.version_no },
      );
      shown += 1;
    }
  log(`barang bermerek: ${made} dibuat, ${shown} ditampilkan`);

  // The first sample goods (without a brand, with a photo).
  const plain = [];
  for (const [code] of PRODUCTS) {
    const product = products.get(code);
    if (!product) continue;
    const state = await api.get(admin, `/api/v1/products/${product.id}/publication`);
    if (!state.public_enabled && !state.public_slug) plain.push(product.id);
  }
  if (plain.length) {
    const result = await api.post(
      admin,
      '/api/v1/publication/products/bulk',
      { action: 'PUBLISH', product_ids: plain },
      { key: key('tampil-foto', ...plain) },
    );
    log(`barang berfoto: ${result.changed} ditampilkan`);
  } else log('barang berfoto: sudah tampil');

  const { counts } = await api.get(admin, '/api/v1/publication/products?page_size=1');
  log(`SELESAI: ${counts.shown} barang tampil di katalog publik`);
}

try {
  await run();
} catch (error) {
  process.exitCode = 1;
  process.stderr.write(
    `Isi katalog: GAGAL — ${error instanceof Error ? error.message : 'tidak diketahui'}\n`,
  );
} finally {
  await api.logoutAll();
}
