import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// CRD-01c (REC-01, Lock API PAY-07/PAY-08): the owner reads receivable aging, filters to late
// payers, downloads the CSV and opens one customer's ledger. Read only; synthetic data.
const companyId = '79000000-0000-4000-8000-000000000001';
const customerId = '79000000-0000-4000-8000-000000000002';
const zero = { current: '0.00', d1_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00' };

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '79000000-0000-4000-8000-000000000099',
      server_time: '2026-11-25T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: customerId, username: 'pemilik', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['finance.receivable.read', 'payment.receipt.create'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '79000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
const row = {
  customer_id: customerId,
  customer_no: 'C-0001',
  name: 'Kontraktor Jaya',
  outstanding: '350000.00',
  buckets: { ...zero, current: '100000.00', d1_30: '200000.00', d90_plus: '50000.00' },
  credit_balance: '0.00',
  open_invoices: 3,
  overdue_invoices: 2,
  oldest_due_date: '2026-08-17',
  max_days_past_due: 100,
  state: 'CREDIT_HOLD',
  credit: {
    credit_limit: '1000000.00',
    payment_term_days: 14,
    credit_status: 'ACTIVE',
    available: '650000.00',
  },
};
const other = {
  ...row,
  customer_id: '79000000-0000-4000-8000-000000000004',
  customer_no: 'C-0002',
  name: 'Toko Makmur',
  outstanding: '80000.00',
  buckets: { ...zero, current: '80000.00' },
  open_invoices: 1,
  overdue_invoices: 0,
  oldest_due_date: '2026-12-01',
  max_days_past_due: 0,
  state: 'CURRENT',
};
const aging = (only: string) => {
  const customers = only === 'OVERDUE' ? [row] : [row, other];
  const sum = (k: string) =>
    customers.reduce((s, c) => s + Number((c as Record<string, unknown>)[k] ?? 0), 0).toFixed(2);
  const bucket = (k: keyof typeof zero) =>
    customers.reduce((s, c) => s + Number(c.buckets[k]), 0).toFixed(2);
  return {
    data_as_of: '2026-11-25T03:00:00.000Z',
    as_of_date: '2026-11-25',
    grace_days: 7,
    filter: { only },
    totals: {
      current: bucket('current'),
      d1_30: bucket('d1_30'),
      d31_60: bucket('d31_60'),
      d61_90: bucket('d61_90'),
      d90_plus: bucket('d90_plus'),
      outstanding: sum('outstanding'),
      credit_balance: '0.00',
    },
    customers,
  };
};
const ledger = {
  data_as_of: '2026-11-25T03:00:00.000Z',
  as_of_date: '2026-11-25',
  grace_days: 7,
  customer: { id: customerId, customer_no: 'C-0001', name: 'Kontraktor Jaya' },
  credit: { credit_limit: '1000000.00', payment_term_days: 14, credit_status: 'ACTIVE' },
  balance: '350000.00',
  open_invoices: [
    {
      id: '79000000-0000-4000-8000-000000000011',
      document_no: 'INV/PST/202608/0001',
      invoice_date: '2026-08-03',
      due_date: '2026-08-17',
      original_amount: '50000.00',
      balance: '50000.00',
      days_past_due: 100,
      bucket: 'd90_plus',
    },
  ],
  entries: [
    {
      id: '79000000-0000-4000-8000-000000000021',
      occurred_at: '2026-08-03T03:00:00.000Z',
      entry_type: 'INVOICE',
      amount_delta: '50000.00',
      running_balance: '350000.00',
      invoice_document_no: 'INV/PST/202608/0001',
      receipt_document_no: null,
    },
  ],
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('pemilik');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-aging-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('CRD-01c pemilik membaca umur piutang dan rincian pelanggan', async ({ page }, info) => {
  const asked: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'aging-token', expires_at: '2026-11-26T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/receivables' && request.method() === 'GET') {
      expect(request.headers()['x-company-id']).toBe(companyId);
      asked.push(url.searchParams.get('only') ?? '');
      return json(route, envelope(aging(url.searchParams.get('only') ?? 'OUTSTANDING')));
    }
    if (path === `/api/v1/customers/${customerId}/receivable-ledger`)
      return json(route, envelope(ledger));
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/finance/receivables');
  await expect(page.getByRole('heading', { name: 'Umur piutang' })).toBeVisible();
  await expect(page.getByText('Rp 430.000').first()).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel('Tampilkan').selectOption('OVERDUE');
  await expect(page.getByText('Toko Makmur')).toHaveCount(0);
  expect(asked).toEqual(['OUTSTANDING', 'OVERDUE']);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Unduh CSV' }).click();
  expect((await download).suggestedFilename()).toBe('umur-piutang-2026-11-25.csv');

  await page.getByRole('link', { name: 'Lihat rincian' }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/finance/receivables/${customerId}$`));
  await expect(page.getByRole('heading', { name: 'Kontraktor Jaya' })).toBeVisible();
  await expect(page.getByText('Telat lebih dari 90 hari')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Catat pembayaran' })).toBeVisible();
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('receivable-ledger.png'), fullPage: true });
});
