import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const companyId = '73000000-0000-4000-8000-000000000001';
const branchId = '73000000-0000-4000-8000-000000000002';
const warehouseId = '73000000-0000-4000-8000-000000000003';
const locationId = '73000000-0000-4000-8000-000000000004';
const skuId = '73000000-0000-4000-8000-000000000005';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '73000000-0000-4000-8000-000000000099',
      server_time: '2026-09-27T06:00:00.000Z',
      data_as_of: '2026-09-27T05:59:59.000Z',
      freshness_status: 'CURRENT',
      next_cursor: null,
    },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}

function profile() {
  return {
    user: { id: skuId, username: 'warehouse', account_status: 'ACTIVE', mfa_enabled: false },
    permissions: ['inventory.balance.read'],
    roles: [],
    effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: warehouseId, effect: 'ALLOW' }],
    session: {
      id: '73000000-0000-4000-8000-000000000006',
      version_no: 1,
      mfa_level: 'NONE',
      context: {
        company_id: companyId,
        branch_id: branchId,
        warehouse_id: warehouseId,
        counter_id: null,
      },
    },
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('warehouse');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

test('AC-INV-01-01/02/04/06 PASS_F2A7A_SCOPE current stock is accessible and responsive', async ({
  page,
}) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login')
      return json(
        route,
        envelope({ access_token: 'inventory-token', expires_at: '2026-09-28T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/stock-balances')
      return json(
        route,
        envelope([
          {
            company_id: companyId,
            sku_id: skuId,
            sku: 'SKU-SEMEN-001',
            product_id: '73000000-0000-4000-8000-000000000007',
            product_code: 'PRD-SEMEN',
            product_name: 'Semen Portland',
            base_unit_id: '73000000-0000-4000-8000-000000000008',
            base_unit_code: 'SAK',
            base_unit_name: 'Sak',
            stock_location_id: locationId,
            location_code: 'SELLABLE',
            location_name: 'Rak Penjualan',
            location_type: 'WAREHOUSE',
            branch_id: branchId,
            branch_code: 'CBG-01',
            branch_name: 'Cabang Utama',
            warehouse_id: warehouseId,
            warehouse_code: 'GDG-01',
            warehouse_name: 'Gudang Utama',
            on_hand: '10.2500',
            reserved: '1.1250',
            available: '-0.0001',
            negative_stock_anomaly: true,
            version_no: 1,
            last_ledger_id: null,
            updated_at: '2026-09-27T06:00:00.000Z',
          },
        ]),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await openPrimaryLink(page, 'Persediaan');
  await page.getByRole('link', { name: 'Stok per lokasi', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/stock$/);
  await expect(page.getByRole('heading', { name: 'Stok saat ini' })).toBeVisible();

  const mobile = (page.viewportSize()?.width ?? 1024) <= 760;
  const visibleStock = mobile
    ? page.locator('.inventory-stock-cards')
    : page.locator('.inventory-stock-table');
  await expect(visibleStock).toBeVisible();
  await expect(visibleStock.getByText('SKU-SEMEN-001')).toBeVisible();
  await expect(visibleStock.getByText('-0,0001')).toBeVisible();
  await expect(visibleStock.getByText('Peringatan: stok negatif')).toBeVisible();

  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
