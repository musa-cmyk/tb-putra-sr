import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// RPT-SALES-01 (RPT-01 preview, PRD-RPT-001/002): the owner reads the sales report, switches to
// "last 7 days" and downloads the CSV. Read only; synthetic data.
const companyId = '7a000000-0000-4000-8000-000000000001';
const branches = [
  { id: '7a000000-0000-4000-8000-000000000011', code: 'PST', name: 'Toko Pusat' },
  { id: '7a000000-0000-4000-8000-000000000012', code: 'SMU', name: 'Cabang Sambi' },
];

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '7a000000-0000-4000-8000-000000000099',
      server_time: '2026-11-25T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: companyId, username: 'pemilik', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['report.read', 'sales.order.read', 'payment.receipt.read'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '7a000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
const summary = (from: string, to: string, days: number) => ({
  data_as_of: '2026-11-25T03:00:00.000Z',
  metric_version: 'SALES-SUMMARY-2',
  period: { from, to, days, timezone: 'Asia/Jakarta' },
  date_basis: {
    sales: 'INVOICE_POSTED',
    payments: 'RECEIPT_POSTED',
    voids: 'VOID_POSTED',
    returns: 'RETURN_SETTLED',
  },
  scope: { all_allowed: true, branches },
  totals: {
    invoices: 4,
    booked_sales: '612500.00',
    cash_sales: '462500.00',
    credit_sales: '150000.00',
    discount_total: '2500.00',
    average_sale: '153125.00',
    voided_invoices: 1,
    voided_amount: '62000.00',
    voids_posted: 1,
    void_refunds: '62000.00',
    returns_settled: 1,
    returns_value: '12500.00',
    net_sales: '600000.00',
    collected: '462500.00',
  },
  days:
    days > 1
      ? [
          {
            date: from,
            invoices: 1,
            booked_sales: '150000.00',
            voided_amount: '0.00',
            returns_value: '0.00',
            collected: '0.00',
          },
          {
            date: to,
            invoices: 3,
            booked_sales: '462500.00',
            voided_amount: '62000.00',
            returns_value: '12500.00',
            collected: '462500.00',
          },
        ]
      : [
          {
            date: to,
            invoices: 4,
            booked_sales: '612500.00',
            voided_amount: '62000.00',
            returns_value: '12500.00',
            collected: '462500.00',
          },
        ],
  payments_by_method: [
    { code: 'TUNAI', name: 'Tunai', method_type: 'CASH', receipts: 2, amount: '312500.00' },
    { code: 'QRIS', name: 'QRIS statis', method_type: 'QRIS', receipts: 1, amount: '150000.00' },
  ],
  branches: [
    {
      branch_id: branches[0]!.id,
      code: 'PST',
      name: 'Toko Pusat',
      invoices: 4,
      booked_sales: '612500.00',
    },
    {
      branch_id: branches[1]!.id,
      code: 'SMU',
      name: 'Cabang Sambi',
      invoices: 0,
      booked_sales: '0.00',
    },
  ],
  top_products: [
    {
      sku_id: '7a000000-0000-4000-8000-000000000021',
      sku: 'SMN-50',
      name: 'Semen PC 50 kg',
      unit: 'Sak',
      qty_base: '6.0000',
      amount: '390000.00',
      orders: 3,
    },
  ],
  profit: {
    method: 'WEIGHTED_AVERAGE',
    goods_sales: '600000.00',
    cogs: '450000.00',
    returns_value: '12500.00',
    returns_cost: '9000.00',
    net_goods_sales: '587500.00',
    net_cogs: '441000.00',
    gross_profit: '146500.00',
    margin_percent: '24.94',
    not_delivered: { lines: 0, sales: '0.00' },
    unknown_cost: { lines: 1, sales: '12500.00' },
    unknown_cost_returns: '0.00',
  },
});

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('pemilik');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-report-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('RPT-SALES-01 pemilik membaca laporan penjualan dan mengunduh CSV', async ({ page }, info) => {
  const asked: Array<Record<string, string>> = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'report-token', expires_at: '2026-11-26T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/reports/sales-summary' && request.method() === 'GET') {
      expect(request.headers()['x-company-id']).toBe(companyId);
      const q = Object.fromEntries(url.searchParams);
      asked.push(q);
      const days = q.from === q.to ? 1 : 7;
      return json(route, envelope(summary(q.from!, q.to!, days)));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/reports/sales');
  await expect(page.getByRole('heading', { name: 'Laporan penjualan' })).toBeVisible();
  await expect(page.getByText('Rp 612.500').first()).toBeVisible();
  await expect(page.getByText('QRIS statis')).toBeVisible();
  // COST-01: net sales after returns and gross profit with margin.
  await expect(page.getByText('Rp 600.000').first()).toBeVisible();
  await expect(page.getByText('Rp 146.500')).toBeVisible();
  await expect(page.getByText('24,94%')).toBeVisible();
  await expect(page.getByText('Modal belum diketahui: Rp 12.500 (1 baris)')).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  expect(asked[0]!.from).toBe(asked[0]!.to);

  await page.getByRole('combobox', { name: 'Periode' }).selectOption('LAST7');
  await expect(page.getByRole('table', { name: 'Per hari' })).toBeVisible();
  const last = asked.at(-1)!;
  expect(last.from < last.to).toBe(true);

  await page.getByRole('combobox', { name: 'Cabang' }).selectOption({ label: 'Cabang Sambi' });
  await expect.poll(() => asked.at(-1)!.branch_id).toBe(branches[1]!.id);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Unduh CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^laporan-penjualan-.*\.csv$/u);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('sales-report.png'), fullPage: true });
});
