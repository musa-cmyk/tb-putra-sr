import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// CRD-01b (Owner decisions 2026-11-22 CR-02/CR-03): a credit sale over the limit is requested for
// the Pemeriksa; the request needs the counter context and an Idempotency-Key and changes nothing.
const companyId = '78000000-0000-4000-8000-000000000001';
const orderId = '78000000-0000-4000-8000-000000000002';
const branchId = '78000000-0000-4000-8000-000000000011';
const warehouseId = '78000000-0000-4000-8000-000000000012';
const counterId = '78000000-0000-4000-8000-000000000013';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '78000000-0000-4000-8000-000000000099',
      server_time: '2026-11-22T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: orderId, username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['sales.order.read', 'sales.order.post', 'sales.order.credit_override'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '78000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: {
      company_id: companyId,
      branch_id: branchId,
      warehouse_id: warehouseId,
      counter_id: counterId,
    },
  },
};
const check = (requested: boolean) => ({
  order: {
    id: orderId,
    document_no: 'SO/PST/202611/0020',
    status: 'CONFIRMED',
    version_no: 3,
    grand_total: '1200000.00',
    settlement_intent: 'CREDIT',
  },
  credit_allowed: true,
  profile: { credit_limit: '5000000.00', payment_term_days: 14 },
  exposure: {
    outstanding: '4500000.00',
    overdue_invoices: 0,
    overdue_amount: '0.00',
    grace_days: 7,
    after_sale: '5700000.00',
  },
  due_date_if_posted_today: '2026-12-06',
  reasons: ['OVER_LIMIT'],
  needs_override: true,
  override_ready: false,
  reason_codes: [
    {
      id: '78000000-0000-4000-8000-000000000031',
      name: 'Pelanggan langganan yang sudah dikenal',
      requires_note: false,
    },
  ],
  current: requested
    ? {
        id: '78000000-0000-4000-8000-000000000041',
        status: 'REQUESTED',
        approval_request_id: '78000000-0000-4000-8000-000000000042',
        approval_status: 'PENDING',
        expires_at: null,
        expired: false,
        order_version: 3,
      }
    : null,
});

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('kasir');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-credit-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('CRD-01b kasir meminta pengecualian kredit; halaman kredit dapat diakses', async ({
  page,
}, info) => {
  let requested = false;
  const bodies: unknown[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'credit-token', expires_at: '2026-11-23T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-orders/${orderId}/credit-check`) {
      expect(request.headers()['x-counter-id']).toBe(counterId);
      return json(route, envelope(check(requested)));
    }
    if (path === `/api/v1/sales-orders/${orderId}/credit-override` && request.method() === 'POST') {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.headers()['x-branch-id']).toBe(branchId);
      bodies.push(request.postDataJSON());
      requested = true;
      return json(
        route,
        envelope({
          id: '78000000-0000-4000-8000-000000000041',
          sales_order_id: orderId,
          order_document_no: 'SO/PST/202611/0020',
          status: 'REQUESTED',
          amount_limit: '1200000.00',
          reasons: ['OVER_LIMIT'],
          approval: {
            id: '78000000-0000-4000-8000-000000000042',
            document_no: 'APR-000042',
            status: 'PENDING',
          },
        }),
        202,
      );
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto(`/sales/orders/${orderId}/credit`);
  await expect(page.getByRole('heading', { name: 'Kredit / tempo penjualan' })).toBeVisible();
  await expect(page.getByText('Rp 5.700.000')).toBeVisible();
  await expect(page.getByText('2026-12-06')).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page
    .getByLabel('Alasan pengecualian')
    .selectOption({ label: 'Pelanggan langganan yang sudah dikenal' });
  await page.getByRole('button', { name: 'Minta persetujuan Pemeriksa' }).click();
  await expect(page.getByText('Pengajuan terkirim.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Minta persetujuan Pemeriksa' })).toBeHidden();
  expect(bodies).toEqual([
    {
      expected_version: 3,
      reason_code_id: '78000000-0000-4000-8000-000000000031',
    },
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('sales-credit.png'), fullPage: true });
});
