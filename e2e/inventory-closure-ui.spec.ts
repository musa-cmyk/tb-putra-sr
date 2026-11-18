import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const company = '97000000-0000-4000-8000-000000000001';
const sku = '97000000-0000-4000-8000-000000000002';
const warehouse = '97000000-0000-4000-8000-000000000003';
const transfer = '97000000-0000-4000-8000-000000000004';
function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: company,
      server_time: '2026-10-06T00:00:00Z',
      data_as_of: '2026-10-06T00:00:00Z',
      freshness_status: 'CURRENT',
      next_cursor: null,
    },
  };
}
async function signIn(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path === '/api/v1/auth/login')
      data = { access_token: 'test-only-inventory-browser', expires_at: '2099-01-01T00:00:00Z' };
    else if (path === '/api/v1/me')
      data = {
        user: {
          id: sku,
          username: 'inventory-fixture',
          account_status: 'ACTIVE',
          mfa_enabled: false,
        },
        permissions: [
          'inventory.balance.read',
          'inventory.ledger.read',
          'inventory.reservation.read',
          'transfer.read',
        ],
        roles: [],
        effective_scopes: [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }],
        session: {
          id: transfer,
          version_no: 1,
          mfa_level: 'NONE',
          context: { company_id: company, branch_id: null, warehouse_id: null, counter_id: null },
        },
      };
    else if (path === '/api/v1/me/contexts')
      data = { companies: [], branches: [], warehouses: [], counters: [], combinations: [] };
    else if (path === '/api/v1/inventory-summary')
      data = [
        {
          sku_id: sku,
          sku: 'INV-BROWSER',
          product_name: 'Inventory fixture',
          base_unit_code: 'PCS',
          warehouse_id: warehouse,
          warehouse_name: 'Gudang fixture',
          location_type: 'WAREHOUSE',
          on_hand: '900719925474099.1234',
          reserved: '1.0000',
          available: '900719925474098.1234',
          in_transit: '0.0000',
          negative_stock_anomaly: false,
          open_discrepancy_count: 0,
        },
      ];
    else if (path === '/api/v1/stock-reservations')
      data = [
        {
          id: sku,
          sku_id: sku,
          sku: 'INV-BROWSER',
          base_unit_code: 'PCS',
          stock_location_id: transfer,
          location_code: 'RACK',
          warehouse_id: warehouse,
          stock_transfer_id: transfer,
          stock_transfer_item_id: sku,
          document_no: 'TRF-BROWSER',
          quantity_reserved_base: '5.0000',
          quantity_consumed_base: '1.0000',
          quantity_remaining_base: '4.0000',
          status: 'PARTIAL',
          version_no: 2,
          created_at: '2026-10-06T00:00:00Z',
          updated_at: '2026-10-06T00:00:00Z',
        },
      ];
    else if (path === '/api/v1/inventory-reconciliation') data = [];
    else
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'NOT_MOCKED', message: 'Unconfigured browser fixture' },
        }),
      });
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(envelope(data)),
    });
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('inventory-fixture');
  await page.getByLabel('Kata sandi').fill('test-only-browser-fixture');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

test('F2-A closure overview and read-only reservation lineage are responsive and accessible', async ({
  page,
}) => {
  await signIn(page);
  await openPrimaryLink(page, 'Persediaan');
  await expect(page).toHaveURL(/\/inventory$/);
  await expect(page.getByRole('heading', { name: 'Ringkasan persediaan' })).toBeVisible();
  await expect(page.getByText('900.719.925.474.099,1234')).toBeVisible();
  await expect(
    page.getByText(/Stok yang sedang dikirim antar gudang tidak dihitung/),
  ).toBeVisible();
  // The header and workspace both offer the permission-aware reservation link.
  await page.getByRole('link', { name: 'Stok dicadangkan', exact: true }).last().click();
  await expect(page).toHaveURL(/\/inventory\/reservations$/);
  await expect(page.getByRole('link', { name: 'TRF-BROWSER' })).toHaveAttribute(
    'href',
    `/inventory/transfers/${transfer}`,
  );
  await expect(page.getByTitle('4.0000', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /release|lepaskan|post/i })).toHaveCount(0);
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('F2-A closure reservation failure is safe and retryable', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/v1/stock-reservations*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'INTERNAL_ERROR', message: 'private database detail' },
      }),
    }),
  );
  await openPrimaryLink(page, 'Stok dicadangkan');
  await expect(page.getByRole('button', { name: 'Coba lagi' })).toBeVisible();
  await expect(page.getByText('private database detail')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'TRF-BROWSER' })).toHaveCount(0);
});
