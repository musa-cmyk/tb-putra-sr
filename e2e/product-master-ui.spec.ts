import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const companyId = '71000000-0000-4000-8000-000000000001';
const categoryId = '71000000-0000-4000-8000-000000000002';
const brandId = '71000000-0000-4000-8000-000000000003';
const unitId = '71000000-0000-4000-8000-000000000004';
const productId = '71000000-0000-4000-8000-000000000005';
const skuId = '71000000-0000-4000-8000-000000000006';
const skuUnitId = '71000000-0000-4000-8000-000000000007';

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '71000000-0000-4000-8000-000000000099',
      server_time: '2026-09-20T04:00:00.000Z',
      next_cursor: nextCursor,
    },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}

function base(id: string, code: string, name: string) {
  return {
    id,
    company_id: companyId,
    code,
    name,
    active: true,
    version_no: 1,
    created_at: '2026-09-20T00:00:00.000Z',
    created_by: id,
    updated_at: '2026-09-20T00:00:00.000Z',
    updated_by: null,
    deleted_at: null,
  };
}

const category = {
  ...base(categoryId, 'CAT', 'Kategori Utama'),
  parent_id: null,
  path_cache: null,
};
const brand = { ...base(brandId, 'BRAND', 'Merek Utama'), description: null };
const unit = { ...base(unitId, 'PCS', 'Pieces'), dimension: 'COUNT', decimal_scale: 0 };
const product = {
  ...base(productId, 'PRD-001', 'Produk Operasional'),
  alias: 'Produk Uji',
  category_id: categoryId,
  brand_id: brandId,
  description: 'Deskripsi kanonik',
};
const sku = {
  id: skuId,
  company_id: companyId,
  product_id: productId,
  sku: 'SKU-001',
  barcode: null,
  base_unit_id: unitId,
  purchase_enabled: true,
  sales_enabled: true,
  active: true,
  version_no: 1,
  created_at: '2026-09-20T00:00:00.000Z',
  created_by: skuId,
  updated_at: '2026-09-20T00:00:00.000Z',
  updated_by: null,
  deleted_at: null,
};

function profile() {
  return {
    user: { id: skuId, username: 'master', account_status: 'ACTIVE', mfa_enabled: false },
    permissions: [
      'master.product.read',
      'master.product.create',
      'master.product.update',
      'master.product.deactivate',
      'master.sku.read',
      'master.sku.create',
      'master.sku.update',
      'master.sku.deactivate',
      'master.sku_unit.read',
      'master.sku_unit.create',
      'master.sku_unit.update',
      'master.sku_unit.deactivate',
      'master.category.read',
      'master.category.create',
      'master.category.update',
      'master.category.deactivate',
      'master.brand.read',
      'master.brand.create',
      'master.brand.update',
      'master.brand.deactivate',
      'master.unit.read',
      'master.unit.create',
      'master.unit.update',
      'master.unit.deactivate',
    ],
    roles: [],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
    session: {
      id: productId,
      version_no: 1,
      mfa_level: 'NONE',
      context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
    },
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('master');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

async function noOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
}

test('AC-MST-01-01..06 PASS_F1A_SCOPE product/reference hierarchy is accessible and responsive', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login')
      return json(
        route,
        envelope({ access_token: 'master-token', expires_at: '2026-09-21T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/master/categories') return json(route, envelope([category]));
    if (path === '/api/v1/master/brands') return json(route, envelope([brand]));
    if (path === '/api/v1/master/units') return json(route, envelope([unit]));
    if (path === '/api/v1/master/products') return json(route, envelope([product]));
    if (path === `/api/v1/master/products/${productId}`) return json(route, envelope(product));
    if (path === `/api/v1/master/products/${productId}/skus`) return json(route, envelope([sku]));
    if (path === `/api/v1/master/skus/${skuId}/units`)
      return json(
        route,
        envelope({
          sku: { id: skuId, sku: sku.sku, base_unit_id: unitId, version_no: 1 },
          revisions: [
            {
              id: skuUnitId,
              unit_id: unitId,
              unit_code: 'PCS',
              unit_name: 'Pieces',
              barcode: null,
              conversion_to_base: '1.00000000',
              revision_no: 1,
              effective_from: '2026-09-20T00:00:00.000Z',
              effective_to: null,
              supersedes_sku_unit_id: null,
              active: true,
              allow_sales: true,
              allow_purchase: true,
              version_no: 1,
              currently_effective: true,
            },
          ],
          pending: [],
        }),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await openPrimaryLink(page, 'Data master');
  await expect(page.getByRole('heading', { name: 'Daftar produk' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'PRD-001' })).toBeVisible();
  await page.getByRole('link', { name: 'PRD-001' }).click();
  await expect(page.getByRole('heading', { name: 'Produk Operasional' })).toBeVisible();
  await page.getByRole('button', { name: /SKU-001/ }).click();
  await expect(page.getByRole('cell', { name: '1.00000000' })).toBeVisible();
  await expect(page.getByText(/Unit dasar tidak dapat diganti/)).toBeVisible();
  await expect(page.getByText(/Barcode dipertahankan permanen/)).toHaveCount(0);
  await noOverflow(page);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});

test('AC-MST-01-02 shows no protected product rows after scope denial', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login')
      return json(
        route,
        envelope({ access_token: 'denied-token', expires_at: '2026-09-21T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/master/products')
      return json(
        route,
        { error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' }, meta: { request_id: 'hidden' } },
        403,
      );
    return json(route, envelope([]));
  });
  await signIn(page);
  await openPrimaryLink(page, 'Data master');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Anda tidak memiliki izin' }),
  ).toContainText('Anda tidak memiliki izin');
  await expect(page.getByText('Produk Operasional')).toHaveCount(0);
  await noOverflow(page);
});
