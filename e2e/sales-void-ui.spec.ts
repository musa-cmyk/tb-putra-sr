import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// VOID-01 (Owner decisions 2026-11-22; Lock API SAL-09): the cashier requests a same-day void;
// the request needs the counter context and an Idempotency-Key and changes nothing by itself.
const companyId = '77000000-0000-4000-8000-000000000001';
const orderId = '77000000-0000-4000-8000-000000000002';
const branchId = '77000000-0000-4000-8000-000000000011';
const warehouseId = '77000000-0000-4000-8000-000000000012';
const counterId = '77000000-0000-4000-8000-000000000013';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '77000000-0000-4000-8000-000000000099',
      server_time: '2026-11-22T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: orderId, username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['sales.order.read', 'sales.order.void'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '77000000-0000-4000-8000-000000000003',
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
const context = (requested: boolean) => ({
  order: { id: orderId, document_no: 'SO/PST/202611/0012', status: 'POSTED', version_no: 3 },
  invoice: {
    document_no: 'INV/PST/202611/0012',
    original_amount: '162000.00',
    invoice_date: '2026-11-22',
  },
  refund_amount: '162000.00',
  drawer: {
    id: '77000000-0000-4000-8000-000000000021',
    document_no: 'KAS/PST/0004',
    expected_amount: '500000.00',
  },
  eligible: !requested,
  blockers: requested ? ['PENDING_REQUEST'] : [],
  reasons: [
    {
      id: '77000000-0000-4000-8000-000000000031',
      name: 'Salah input transaksi',
      requires_note: false,
    },
  ],
  current: requested
    ? {
        id: '77000000-0000-4000-8000-000000000041',
        status: 'REQUESTED',
        approval_request_id: '77000000-0000-4000-8000-000000000042',
        approval_status: 'PENDING',
        refund_amount: '162000.00',
        requested_at: '2026-11-22T03:00:00.000Z',
        posted_at: null,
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
      value: 'synthetic-void-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('VOID-01 kasir mengajukan batal; penjualan menunggu pemeriksa dan halaman dapat diakses', async ({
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
        envelope({ access_token: 'void-token', expires_at: '2026-11-23T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-orders/${orderId}/void-context`) {
      expect(request.headers()['x-counter-id']).toBe(counterId);
      return json(route, envelope(context(requested)));
    }
    if (path === `/api/v1/sales-orders/${orderId}/void` && request.method() === 'POST') {
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.headers()['x-branch-id']).toBe(branchId);
      bodies.push(request.postDataJSON());
      requested = true;
      return json(
        route,
        envelope({
          id: '77000000-0000-4000-8000-000000000041',
          sales_order_id: orderId,
          order_document_no: 'SO/PST/202611/0012',
          invoice_document_no: 'INV/PST/202611/0012',
          status: 'REQUESTED',
          refund_amount: '162000.00',
          refund_cash_session_id: '77000000-0000-4000-8000-000000000021',
          approval: {
            id: '77000000-0000-4000-8000-000000000042',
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
  await page.goto(`/sales/orders/${orderId}/void`);
  await expect(page.getByRole('heading', { name: 'Batalkan penjualan' })).toBeVisible();
  await expect(page.getByText('KAS/PST/0004', { exact: false })).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel('Alasan pembatalan').selectOption({ label: 'Salah input transaksi' });
  await page.getByRole('button', { name: 'Ajukan pembatalan' }).click();
  await expect(page.getByText('Pengajuan terkirim.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ajukan pembatalan' })).toBeHidden();
  expect(bodies).toEqual([
    {
      expected_version: 3,
      reason_code_id: '77000000-0000-4000-8000-000000000031',
    },
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('sales-void.png'), fullPage: true });
});
