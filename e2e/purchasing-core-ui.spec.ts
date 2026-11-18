import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Route } from '@playwright/test';
import { openPrimaryLink } from './helpers/navigation';
const company = '78000000-0000-4000-8000-000000000001',
  id = '78000000-0000-4000-8000-000000000002',
  line = '78000000-0000-4000-8000-000000000003';
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify({ data, meta: { request_id: id, server_time: '2026-10-07T00:00:00Z' } }),
  });
}
const profile = {
  user: { id, username: 'test-purchasing', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: [
    'purchase.order.read',
    'purchase.order.submit',
    'purchase.order.update',
    'purchase.receipt.read',
    'purchase.receipt.reverse',
  ],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }],
  session: {
    id,
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: company, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
test('F4 partial GR reversal preserves exact quantity, independent approval presentation and accessibility', async ({
  page,
}) => {
  let counterRequests = 0;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(route, {
        access_token: 'playwright-fixture-token',
        expires_at: '2099-01-01T00:00:00Z',
      });
    if (path === '/api/v1/me') return json(route, profile);
    if (path === '/api/v1/me/contexts')
      return json(route, {
        companies: [{ id: company, code: 'F4', name: 'F4 browser fixture' }],
        branches: [],
        warehouses: [],
        counters: [],
        combinations: [profile.session.context],
      });
    if (path === '/api/v1/goods-receipts')
      return json(route, {
        items: [{ id, document_no: 'TEST-GR-PARTIAL', status: 'POSTED', version_no: 2 }],
        next_cursor: null,
      });
    if (path === `/api/v1/goods-receipts/${id}/reverse`) {
      counterRequests++;
      expect(request.postDataJSON()).toMatchObject({
        expected_version: 2,
        lines: [{ goods_receipt_item_id: line, quantity_base: '2.1250' }],
      });
      expect(request.headers()['idempotency-key']).toBeTruthy();
      return json(
        route,
        { id, status: 'REQUESTED', version_no: 2, approval: { id, status: 'PENDING' } },
        201,
      );
    }
    if (path === '/api/v1/goods-receipts/options')
      return json(route, { reasons: [{ id, code: 'UAT', name: 'UAT correction' }], locations: [] });
    if (path === `/api/v1/goods-receipts/${id}`)
      return json(route, {
        id,
        document_no: 'TEST-GR-PARTIAL',
        warehouse_id: id,
        status: 'POSTED',
        version_no: 2,
        reversal_condition: 'NONE',
        lines: [
          {
            id: line,
            sku_id: 'TEST-SKU',
            accepted_qty_base: '10.0000',
            rejected_qty_base: '0.0000',
            remaining_reversible_qty: '8.0000',
          },
        ],
        discrepancies: [],
      });
    return json(route, { items: [], next_cursor: null });
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('test-purchasing');
  await page.getByLabel('Kata sandi', { exact: true }).fill('playwright-local-fixture');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  await openPrimaryLink(page, 'Pembelian');
  await page.getByRole('link', { name: 'Penerimaan barang (GR)', exact: true }).click();
  await page.getByRole('link', { name: 'TEST-GR-PARTIAL', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'TEST-GR-PARTIAL' })).toBeVisible();
  await page.getByLabel('Alasan wajib').fill('F4 correction');
  await page.getByLabel('Kode alasan Purchasing').selectOption(id);
  await page.getByLabel(/Qty dasar dibalik/).fill('2.1250');
  await page.getByRole('button', { name: 'Ajukan reversal' }).click();
  await expect(page.getByText('Tindakan tersimpan.')).toBeVisible();
  expect(counterRequests).toBe(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
test('F4 RETURNED PO offers revision/resubmit while REQUESTED remains immutable', async ({
  page,
}) => {
  let status = 'RETURNED';
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(route, {
        access_token: 'playwright-fixture-token',
        expires_at: '2099-01-01T00:00:00Z',
      });
    if (path === '/api/v1/me') return json(route, profile);
    if (path === '/api/v1/me/contexts')
      return json(route, {
        companies: [{ id: company, code: 'F4', name: 'F4 browser fixture' }],
        branches: [],
        warehouses: [],
        counters: [],
        combinations: [profile.session.context],
      });
    if (path === '/api/v1/purchase-orders')
      return json(route, {
        items: [{ id, document_no: 'TEST-PO-RETURN', status, version_no: 3 }],
        next_cursor: null,
      });
    if (path === `/api/v1/purchase-orders/${id}/submit`) {
      status = 'REQUESTED';
      return json(route, { id, status, version_no: 4 }, 201);
    }
    if (path === `/api/v1/purchase-orders/${id}`)
      return json(route, { id, status, version_no: 3, document_no: 'TEST-PO-RETURN', lines: [] });
    return json(route, { items: [], next_cursor: null });
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('test-purchasing');
  await page.getByLabel('Kata sandi', { exact: true }).fill('playwright-local-fixture');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  await openPrimaryLink(page, 'Pembelian');
  await page.getByRole('link', { name: 'Pesanan pembelian (PO)', exact: true }).click();
  await page.getByRole('link', { name: 'TEST-PO-RETURN', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit draft' })).toBeVisible();
  await page.getByRole('button', { name: 'Kirim ulang' }).click();
  await expect(page.getByText('Menunggu keputusan pemeriksa lain.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit draft' })).toHaveCount(0);
});
