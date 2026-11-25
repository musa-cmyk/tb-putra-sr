import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// PAY-LIST-02: transfer/QRIS receipts (PAY-NC-01b) appear in the payment list next to cash
// receipts and open in their own read view. Read only; synthetic data.
const companyId = '7b000000-0000-4000-8000-000000000001';
const branchId = '7b000000-0000-4000-8000-000000000011';
const counterId = '7b000000-0000-4000-8000-000000000013';
const receiptId = '7b000000-0000-4000-8000-000000000051';

function envelope(data: unknown, meta: Record<string, unknown> = {}) {
  return {
    data,
    meta: {
      request_id: '7b000000-0000-4000-8000-000000000099',
      server_time: '2026-11-25T03:00:00.000Z',
      ...meta,
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: companyId, username: 'pemilik', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['payment.receipt.read'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '7b000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: {
      company_id: companyId,
      branch_id: branchId,
      warehouse_id: null,
      counter_id: counterId,
    },
  },
};
const header = (id: string, kind: 'CASH' | 'NONCASH', code: string, name: string) => ({
  id,
  branch_id: branchId,
  counter_id: counterId,
  customer_id: '7b000000-0000-4000-8000-000000000021',
  document_no: kind === 'CASH' ? 'KW/PST/202611/0001' : 'KW/PST/202611/0002',
  invoice_document_no: 'INV/PST/202611/0007',
  method_code: code,
  method_name: name,
  received_at: '2026-11-25T02:00:00.000000Z',
  status: 'POSTED',
  version_no: 2,
  total_amount: '162000.00',
  payment_kind: kind,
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
      value: 'synthetic-list-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('PAY-LIST-02 struk transfer/QRIS tampil di daftar dan dapat dibuka', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'list-token', expires_at: '2026-11-26T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/payment-receipts' && request.method() === 'GET')
      return json(
        route,
        envelope(
          [
            header(receiptId, 'NONCASH', 'QRIS', 'QRIS statis'),
            header('7b000000-0000-4000-8000-000000000052', 'CASH', 'CASH', 'Tunai'),
          ],
          {
            next_cursor: null,
            data_as_of: '2026-11-25T03:00:00.000Z',
            coverage: 'INVOICE_RECEIPT_SLICE',
            consistency: 'LIVE_KEYSET_READ',
          },
        ),
      );
    if (path === `/api/v1/payment-receipts/${receiptId}`)
      return json(
        route,
        envelope({
          id: receiptId,
          kind: 'NONCASH',
          document_no: 'KW/PST/202611/0002',
          status: 'POSTED',
          version_no: 2,
          branch_id: branchId,
          counter_id: counterId,
          customer_id: '7b000000-0000-4000-8000-000000000021',
          total_amount: '162000.00',
          method: { id: receiptId, code: 'QRIS', name: 'QRIS statis', type: 'QRIS' },
          bank: null,
          reference_no: 'QR-777-ABC',
          invoice: {
            id: receiptId,
            document_no: 'INV/PST/202611/0007',
            original_amount: '162000.00',
            remaining_amount: '0.00',
          },
          posting: { id: receiptId, posted_at: '2026-11-25T02:00:01.000Z' },
          permitted_actions: [],
        }),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/payments/receipts');
  await expect(page.getByRole('heading', { name: 'Bukti pembayaran' })).toBeVisible();
  await expect(page.getByText('QRIS — QRIS statis')).toBeVisible();
  await page.getByRole('link', { name: 'KW/PST/202611/0002' }).click();
  await expect(page).toHaveURL(new RegExp(`/payments/receipts/${receiptId}\\?kind=noncash$`));
  await expect(page.getByRole('heading', { name: 'Pembayaran transfer / QRIS' })).toBeVisible();
  await expect(page.getByText('QR-777-ABC')).toBeVisible();
  await expect(page.getByText('Tercatat lunas')).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
