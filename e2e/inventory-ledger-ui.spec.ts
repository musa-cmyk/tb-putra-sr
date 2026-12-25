import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const companyId = '75000000-0000-4000-8000-000000000001';
const warehouseId = '75000000-0000-4000-8000-000000000002';
const locationId = '75000000-0000-4000-8000-000000000003';
const skuId = '75000000-0000-4000-8000-000000000004';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '75000000-0000-4000-8000-000000000099',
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
    user: { id: skuId, username: 'auditor', account_status: 'ACTIVE', mfa_enabled: false },
    permissions: ['inventory.ledger.read'],
    roles: [],
    effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: warehouseId, effect: 'ALLOW' }],
    session: {
      id: '75000000-0000-4000-8000-000000000005',
      version_no: 1,
      mfa_level: 'NONE',
      context: {
        company_id: companyId,
        branch_id: null,
        warehouse_id: warehouseId,
        counter_id: null,
      },
    },
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('auditor');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

test('F2-A.7b INV-02 stock ledger is accessible and responsive', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login')
      return json(
        route,
        envelope({ access_token: 'ledger-token', expires_at: '2026-09-28T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/inventory-ledger')
      return json(
        route,
        envelope([
          {
            id: '75000000-0000-4000-8000-000000000006',
            inventory_posting_id: '75000000-0000-4000-8000-000000000007',
            sequence_no: 1,
            occurred_at: '2026-09-27T06:00:00.000Z',
            posted_at: '2026-09-27T06:00:01.000Z',
            correlation_id: 'corr-ledger-e2e',
            sku_id: skuId,
            sku: 'SKU-SEMEN-001',
            product_code: 'PRD-SEMEN',
            product_name: 'Semen Portland',
            stock_location_id: locationId,
            location_code: 'SELLABLE',
            location_name: 'Rak Penjualan',
            location_type: 'WAREHOUSE',
            branch_id: null,
            warehouse_id: warehouseId,
            movement_type: 'TRANSFER_IN',
            qty_delta_base: '10.2500',
            balance_after_base: '20.5000',
            reason_code_id: null,
            posting_type: 'TRANSFER',
            reference_type: 'STOCK_TRANSFER',
            reference_id: '75000000-0000-4000-8000-000000000008',
            reference_line_id: null,
            reversal_of_id: null,
          },
        ]),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await openPrimaryLink(page, 'Kartu stok');
  await expect(page).toHaveURL(/\/inventory\/ledger$/);
  await expect(page.getByRole('heading', { name: 'Riwayat buku stok' })).toBeVisible();

  const mobile = (page.viewportSize()?.width ?? 1024) <= 760;
  const visibleLedger = mobile
    ? page.locator('.inventory-ledger-cards')
    : page.locator('.inventory-ledger-table');
  await expect(visibleLedger).toBeVisible();
  await expect(visibleLedger.getByText('SKU-SEMEN-001')).toBeVisible();
  await expect(visibleLedger.getByText('10,25', { exact: true })).toBeVisible();
  await expect(visibleLedger.getByText('20,5', { exact: true })).toBeVisible();
  // STOCK-NAME-03: identifiers for an audit are folded away and open on request.
  await expect(visibleLedger.getByText('corr-ledger-e2e')).toBeHidden();
  await visibleLedger.getByText('Data teknis untuk audit').first().click();
  await expect(visibleLedger.getByText('STOCK_TRANSFER').last()).toBeVisible();
  await expect(visibleLedger.getByText('corr-ledger-e2e')).toBeVisible();
  if (!mobile) {
    await expect(visibleLedger).toHaveAttribute('tabindex', '0');
    await visibleLedger.focus();
    await expect(visibleLedger).toBeFocused();
  }

  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
