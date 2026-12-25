import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const ids = {
  company: '77000000-0000-4000-8000-000000000001',
  warehouse: '77000000-0000-4000-8000-000000000002',
  adjustment: '77000000-0000-4000-8000-000000000003',
  approval: '77000000-0000-4000-8000-000000000004',
  reason: '77000000-0000-4000-8000-000000000005',
  sku: '77000000-0000-4000-8000-000000000006',
  location: '77000000-0000-4000-8000-000000000007',
  skuUnit: '77000000-0000-4000-8000-000000000008',
};

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '77000000-0000-4000-8000-000000000099',
      server_time: '2026-09-27T09:00:00.000Z',
      next_cursor: null,
    },
  };
}

async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}

function profile() {
  return {
    user: { id: ids.sku, username: 'inventory', account_status: 'ACTIVE', mfa_enabled: false },
    permissions: [
      'inventory.adjustment.read',
      'inventory.adjustment.create',
      'inventory.adjustment.post',
    ],
    roles: [],
    effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: ids.warehouse, effect: 'ALLOW' }],
    session: {
      id: '77000000-0000-4000-8000-000000000010',
      version_no: 1,
      mfa_level: 'NONE',
      context: {
        company_id: ids.company,
        branch_id: null,
        warehouse_id: ids.warehouse,
        counter_id: null,
      },
    },
  };
}

function adjustment() {
  return {
    id: ids.adjustment,
    company_id: ids.company,
    branch_id: '77000000-0000-4000-8000-000000000011',
    warehouse_id: ids.warehouse,
    document_no: 'ADJ-2026-0099',
    adjustment_type: 'MANUAL',
    reason_code_id: ids.reason,
    approval_request_id: ids.approval,
    approval_status: 'PENDING',
    effective_workflow_label: 'PENDING_APPROVAL',
    inventory_posting_id: null,
    notes: 'Koreksi hasil hitung fisik',
    status: 'PENDING_APPROVAL',
    correlation_id: 'corr-adjustment-e2e',
    submitted_at: '2026-09-27T09:00:00.000Z',
    submitted_by: ids.sku,
    posted_at: null,
    posted_by: null,
    cancelled_at: null,
    cancelled_by: null,
    version_no: 3,
    created_at: '2026-09-27T08:00:00.000Z',
    created_by: ids.sku,
    updated_at: '2026-09-27T09:00:00.000Z',
    updated_by: ids.sku,
    lines: [
      {
        id: '77000000-0000-4000-8000-000000000012',
        line_no: 1,
        sku_id: ids.sku,
        stock_location_id: ids.location,
        sku_unit_id: ids.skuUnit,
        quantity_delta: '-1.2500',
        qty_delta_base: '-1.2500',
        reason_code_id: null,
        note: 'Selisih fisik',
        inventory_posting_id: null,
        inventory_ledger_id: null,
      },
    ],
  };
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('inventory');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
}

test('F2-A.7c1 stock adjustment list/detail is accessible and responsive', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login') {
      return json(
        route,
        envelope({ access_token: 'adjustment-token', expires_at: '2026-09-28T00:00:00Z' }),
      );
    }
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts') {
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    }
    if (path === '/api/v1/stock-adjustments') return json(route, envelope([adjustment()]));
    if (path === `/api/v1/stock-adjustments/${ids.adjustment}`) {
      return json(route, envelope(adjustment()));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await Promise.all([
    page.waitForURL(/\/inventory\/adjustments$/, { timeout: 15_000 }),
    openPrimaryLink(page, 'Penyesuaian stok'),
  ]);
  await expect(page.getByRole('heading', { name: 'Penyesuaian stok' })).toBeVisible();
  await expect(page.getByText('ADJ-2026-0099')).toBeVisible();
  await Promise.all([
    page.waitForURL(new RegExp(`/inventory/adjustments/${ids.adjustment}$`), { timeout: 15_000 }),
    page.getByRole('link', { name: 'Lihat detail' }).click(),
  ]);
  await expect(page.getByText(/Menunggu keputusan di modul Persetujuan/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Buka permintaan persetujuan' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Setujui|Tolak/ })).toHaveCount(0);

  const mobile = (page.viewportSize()?.width ?? 1024) <= 760;
  const visibleLines = mobile
    ? page.locator('.adjustment-line-cards')
    : page.locator('.adjustment-lines-table');
  await expect(visibleLines).toBeVisible();
  await expect(visibleLines.getByTitle('-1.2500').first()).toBeVisible();
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
