import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// PAY-NC-01b (Owner decision 2026-11-22, NC-01): the cashier records a transfer payment with its
// reference; the page creates the receipt (PAY-02) and posts it (PAY-05) with idempotency keys.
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
  permissions: [
    'payment.receipt.create',
    'payment.receipt.read',
    'master.payment_method.read',
    'master.bank.read',
  ],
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
const receipt = (status: string, version: number) => ({
  id: '78000000-0000-4000-8000-000000000051',
  kind: 'NONCASH',
  document_no: 'KW/PST/202611/0009',
  status,
  version_no: version,
  branch_id: branchId,
  counter_id: counterId,
  customer_id: '78000000-0000-4000-8000-000000000052',
  total_amount: '104000.00',
  method: {
    id: '78000000-0000-4000-8000-000000000061',
    code: 'TRANSFER',
    name: 'Transfer bank',
    type: 'BANK_TRANSFER',
  },
  bank: { id: '78000000-0000-4000-8000-000000000071', code: 'BCA-CONTOH', name: 'BCA (contoh)' },
  reference_no: 'TRX-778899',
  invoice: {
    id: '78000000-0000-4000-8000-000000000081',
    document_no: 'INV/PST/202611/0003',
    original_amount: '104000.00',
    remaining_amount: status === 'POSTED' ? '0.00' : '104000.00',
  },
  posting:
    status === 'POSTED'
      ? { id: '78000000-0000-4000-8000-000000000091', posted_at: '2026-11-22T03:00:00.000Z' }
      : null,
  permitted_actions: status === 'POSTED' ? [] : ['post'],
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
      value: 'synthetic-noncash-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('PAY-NC-01b kasir mencatat transfer lunas dengan referensi dan halaman dapat diakses', async ({
  page,
}, info) => {
  const calls: { path: string; key: string | undefined; body: unknown }[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'noncash-token', expires_at: '2026-11-23T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/payment-methods')
      return json(
        route,
        envelope([
          {
            id: '78000000-0000-4000-8000-000000000060',
            code: 'CASH',
            name: 'Tunai',
            method_type: 'CASH',
            active: true,
          },
          {
            id: '78000000-0000-4000-8000-000000000061',
            code: 'TRANSFER',
            name: 'Transfer bank',
            method_type: 'BANK_TRANSFER',
            active: true,
          },
          {
            id: '78000000-0000-4000-8000-000000000062',
            code: 'QRIS',
            name: 'QRIS statis',
            method_type: 'QRIS',
            active: true,
          },
        ]),
      );
    if (path === '/api/v1/banks')
      return json(
        route,
        envelope([
          {
            id: '78000000-0000-4000-8000-000000000071',
            code: 'BCA-CONTOH',
            name: 'BCA (contoh)',
            active: true,
          },
        ]),
      );
    if (request.method() === 'POST' && path === '/api/v1/payment-receipts') {
      calls.push({ path, key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return json(route, envelope(receipt('DRAFT', 2)), 201);
    }
    if (request.method() === 'POST' && path.endsWith('/post')) {
      calls.push({ path, key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return json(route, envelope(receipt('POSTED', 3)));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/payments/receipts/noncash');
  await expect(page.getByRole('heading', { name: 'Bayar transfer / QRIS' })).toBeVisible();
  await expect(page.getByLabel('Metode').locator('option')).toHaveText([
    'Pilih metode',
    'Transfer bank',
    'QRIS statis',
  ]);
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel('Nomor faktur').fill('INV/PST/202611/0003');
  await page.getByLabel('Metode').selectOption({ label: 'Transfer bank' });
  await page.getByLabel('Rekening tujuan').selectOption({ label: 'BCA (contoh)' });
  await page.getByLabel('Jumlah (Rp)').fill('104.000');
  await page.getByLabel('Nomor referensi transfer / QRIS').fill('TRX-778899');
  await page.getByRole('button', { name: 'Catat lunas', exact: true }).click();
  await expect(
    page.getByText('Pembayaran KW/PST/202611/0009 tercatat', { exact: false }),
  ).toBeVisible();
  expect(calls.map((c) => c.path)).toEqual([
    '/api/v1/payment-receipts',
    '/api/v1/payment-receipts/78000000-0000-4000-8000-000000000051/post',
  ]);
  expect(calls.every((c) => Boolean(c.key))).toBe(true);
  expect(calls[0]!.body).toEqual({
    invoice_document_no: 'INV/PST/202611/0003',
    payment_method_code: 'TRANSFER',
    amount: '104000.00',
    reference_no: 'TRX-778899',
    bank_id: '78000000-0000-4000-8000-000000000071',
  });
  expect(calls[1]!.body).toEqual({ expected_version: 2 });
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('noncash-payment.png'), fullPage: true });
});
