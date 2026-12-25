import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';

const ids = {
  company: '79000000-0000-4000-8000-000000000001',
  warehouse: '79000000-0000-4000-8000-000000000002',
  opname: '79000000-0000-4000-8000-000000000003',
  approval: '79000000-0000-4000-8000-000000000004',
  reason: '79000000-0000-4000-8000-000000000005',
  sku: '79000000-0000-4000-8000-000000000006',
  location: '79000000-0000-4000-8000-000000000007',
  skuUnit: '79000000-0000-4000-8000-000000000008',
  line: '79000000-0000-4000-8000-000000000009',
};

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '79000000-0000-4000-8000-000000000099',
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
      'inventory.opname.read',
      'inventory.opname.create',
      'inventory.opname.count',
      'inventory.opname.review',
      'inventory.opname.post',
      'inventory.balance.read',
      'admin.stock_location.read',
      'admin.reason_code.read',
    ],
    roles: [],
    effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: ids.warehouse, effect: 'ALLOW' }],
    session: {
      id: '79000000-0000-4000-8000-000000000010',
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

function opname() {
  return {
    id: ids.opname,
    company_id: ids.company,
    branch_id: '79000000-0000-4000-8000-000000000011',
    warehouse_id: ids.warehouse,
    document_no: 'OPN-2026-0099',
    reason_code_id: ids.reason,
    notes: 'Opname berkala',
    status: 'PENDING_APPROVAL',
    approval_status: 'PENDING',
    effective_workflow_label: 'PENDING_APPROVAL',
    count_mode: 'SELECTED',
    freeze_movement: true,
    snapshot_at: '2026-09-27T08:00:00.000Z',
    started_at: '2026-09-27T08:00:00.000Z',
    submitted_at: '2026-09-27T09:00:00.000Z',
    submitted_by: ids.sku,
    approval_request_id: ids.approval,
    approved_at: null,
    approved_by: null,
    completed_at: null,
    inventory_posting_id: null,
    cancelled_at: null,
    cancelled_by: null,
    correlation_id: 'corr-opname-e2e',
    version_no: 3,
    created_at: '2026-09-27T08:00:00.000Z',
    created_by: ids.sku,
    updated_at: '2026-09-27T09:00:00.000Z',
    updated_by: ids.sku,
    lines: [
      {
        id: ids.line,
        line_no: 1,
        sku_id: ids.sku,
        stock_location_id: ids.location,
        sku_unit_id: ids.skuUnit,
        system_qty_base: '10.1250',
        system_balance_version: 4,
        snapshot_last_ledger_id: null,
        counted_qty_base: '8.8750',
        variance_qty_base: '-1.2500',
        reason_code_id: ids.reason,
        note: 'Selisih fisik',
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

test('F2-A.7c2 stock opname list/detail is accessible and responsive', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login') {
      return json(
        route,
        envelope({ access_token: 'opname-token', expires_at: '2026-09-28T00:00:00Z' }),
      );
    }
    if (path === '/api/v1/me') return json(route, envelope(profile()));
    if (path === '/api/v1/me/contexts') {
      return json(
        route,
        envelope({
          companies: [],
          branches: [],
          warehouses: [{ id: ids.warehouse, code: 'GDG', name: 'Gudang Utama' }],
          counters: [],
          combinations: [],
        }),
      );
    }
    if (path === '/api/v1/reason-codes') {
      return json(
        route,
        envelope([
          { id: ids.reason, module: 'INVENTORY', code: 'KOREKSI', name: 'Koreksi hitung stok' },
        ]),
      );
    }
    if (path === '/api/v1/stock-locations') return json(route, envelope([]));
    if (path === '/api/v1/stock-balances') {
      return json(
        route,
        envelope([
          {
            sku_id: ids.sku,
            sku: 'SMN-50',
            product_name: 'Semen PC 50 kg',
            base_unit_name: 'Sak',
            stock_location_id: ids.location,
            location_name: 'Rak Utama',
            location_type: 'WAREHOUSE',
            warehouse_id: ids.warehouse,
            on_hand: '10.1250',
          },
        ]),
      );
    }
    if (path === '/api/v1/stock-opnames') return json(route, envelope([opname()]));
    if (path === `/api/v1/stock-opnames/${ids.opname}`) return json(route, envelope(opname()));
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });

  await signIn(page);
  await Promise.all([
    page.waitForURL(/\/inventory\/opname$/, { timeout: 15_000 }),
    openPrimaryLink(page, 'Stok opname'),
  ]);
  await expect(page.getByRole('heading', { name: 'Stok opname', exact: true })).toBeVisible();
  await expect(page.getByText('OPN-2026-0099')).toBeVisible();
  await expect(page.getByText('Pergerakan stok dibekukan')).toBeVisible();
  // STOCK-NAME-01: goods are searched and clicked; nobody types a technical ID.
  await page.getByRole('button', { name: 'Buat opname' }).click();
  const editor = page.locator('.adjustment-editor');
  await expect(editor.getByLabel('Gudang')).toHaveValue(ids.warehouse);
  await editor.getByLabel('Alasan').selectOption({ label: 'Koreksi hitung stok' });
  await editor.getByRole('button', { name: /Semen PC 50 kg.*Tambah/ }).click();
  await expect(editor.getByRole('button', { name: 'Hapus Semen PC 50 kg' })).toBeVisible();
  const formWidths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(formWidths.document).toBeLessThanOrEqual(formWidths.viewport);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await editor.getByRole('button', { name: 'Tutup' }).click();
  await Promise.all([
    page.waitForURL(new RegExp(`/inventory/opname/${ids.opname}$`), { timeout: 15_000 }),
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
  await expect(visibleLines.getByTitle('10.1250').first()).toBeVisible();
  await expect(visibleLines.getByText(/Selisih negatif: -1,25/).first()).toBeVisible();
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  const violations = await new AxeBuilder({ page }).analyze();
  expect(violations.violations).toEqual([]);
});
