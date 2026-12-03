import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// RET-01/02/03 (Owner decisions 2026-11-26): the cashier finds the invoice, returns part of a
// returnable line with a reason, sees why another line cannot be returned, and the request waits
// for the Pemeriksa. Synthetic data only.
const companyId = '7e000000-0000-4000-8000-000000000001';
const invoiceId = '7e000000-0000-4000-8000-000000000002';
const semen = '7e000000-0000-4000-8000-000000000010';
const cat = '7e000000-0000-4000-8000-000000000011';
const wrongBuy = '7e000000-0000-4000-8000-000000000020';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '7e000000-0000-4000-8000-000000000099',
      server_time: '2026-12-03T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: companyId, username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['return.sales.create', 'return.sales.read'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '7e000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
const eligibility = {
  invoice: {
    id: invoiceId,
    document_no: 'INV/PST/202612/0007',
    invoice_date: '2026-12-01',
    customer_name: 'Pak Budi',
    fulfillment_type: 'PICKUP',
  },
  problem: null,
  today: '2026-12-03',
  lines: [
    {
      sales_invoice_item_id: semen,
      line_no: 1,
      description: 'Semen PC 50 kg',
      unit: 'Sak',
      invoice_qty: '7.0000',
      received_qty: '7.0000',
      returned_qty: '0',
      returnable_qty: '7.0000',
      line_total: '455000.00',
      last_day: '2026-12-08',
      blocked_reason: null,
    },
    {
      sales_invoice_item_id: cat,
      line_no: 2,
      description: 'Cat tinting 5 kg',
      unit: 'Kaleng',
      invoice_qty: '1.0000',
      received_qty: '1.0000',
      returned_qty: '0',
      returnable_qty: '0.0000',
      line_total: '250000.00',
      last_day: '2026-12-08',
      blocked_reason: 'Produk ini tidak bisa diretur.',
    },
  ],
  reasons: [{ id: wrongBuy, name: 'Salah beli / kelebihan', requires_note: false }],
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('kasir');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-return-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('RET-01/02 kasir mengajukan retur dari faktur dan menunggu Pemeriksa', async ({ page }) => {
  const created: unknown[] = [];
  let returns: unknown[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'ret-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/sales-returns/eligibility') {
      expect(url.searchParams.get('invoice_no')).toBe('INV/PST/202612/0007');
      return json(route, envelope(eligibility));
    }
    if (path === '/api/v1/sales-returns' && request.method() === 'POST') {
      created.push(request.postDataJSON());
      returns = [
        {
          id: '7e000000-0000-4000-8000-000000000040',
          document_no: 'RTJ/PST/202612/0001',
          status: 'REQUESTED',
          invoice_no: 'INV/PST/202612/0007',
          customer_name: 'Pak Budi',
          return_value: '130000.00',
          requested_at: '2026-12-03T03:00:00.000Z',
        },
      ];
      return json(route, envelope({ document_no: 'RTJ/PST/202612/0001' }), 201);
    }
    if (path === '/api/v1/sales-returns') return json(route, envelope({ items: returns }));
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/sales/returns');
  await expect(page.getByRole('heading', { name: 'Retur penjualan' })).toBeVisible();
  await expect(page.getByText('Belum ada retur.')).toBeVisible();
  await page.getByLabel('Nomor faktur').fill('INV/PST/202612/0007');
  await page.getByRole('button', { name: 'Cari faktur' }).click();
  await expect(page.getByText('Produk ini tidak bisa diretur.')).toBeVisible();
  await page.getByLabel('Jumlah retur Semen PC 50 kg').fill('2');
  await page.getByLabel('Alasan retur Semen PC 50 kg').selectOption(wrongBuy);
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await page.getByRole('button', { name: 'Ajukan retur' }).click();
  await expect(
    page.getByText('Retur RTJ/PST/202612/0001 diajukan dan menunggu persetujuan Pemeriksa.'),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: /RTJ\/PST\/202612\/0001/u })).toBeVisible();
  await expect(page.getByText('Menunggu Pemeriksa')).toBeVisible();
  expect(created).toEqual([
    {
      sales_invoice_id: invoiceId,
      items: [{ sales_invoice_item_id: semen, qty: '2', reason_code_id: wrongBuy }],
    },
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('RET-04/05 kasir menerima barang retur dan memilah layak jual / rusak', async ({ page }) => {
  const returnId = '7e000000-0000-4000-8000-000000000050';
  const itemId = '7e000000-0000-4000-8000-000000000051';
  const received: unknown[] = [];
  let status = 'APPROVED';
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'ret-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({
          ...profile,
          permissions: [...profile.permissions, 'return.sales.receive'],
        }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-returns/${returnId}/receive`) {
      received.push(request.postDataJSON());
      status = 'RECEIVED';
      return json(route, envelope({ document_no: 'RTJ/PST/202612/0001', status }));
    }
    if (path === `/api/v1/sales-returns/${returnId}`)
      return json(
        route,
        envelope({
          id: returnId,
          document_no: 'RTJ/PST/202612/0001',
          status,
          version_no: 2,
          invoice_no: 'INV/PST/202612/0007',
          customer_name: 'Pak Budi',
          items: [
            {
              id: itemId,
              line_no: 1,
              description: 'Semen PC 50 kg',
              unit: 'Sak',
              qty: '3.0000',
              received_qty: '0.0000',
              condition_code: 'PENDING',
            },
          ],
        }),
      );
    if (path === '/api/v1/sales-returns')
      return json(
        route,
        envelope({
          items: [
            {
              id: returnId,
              document_no: 'RTJ/PST/202612/0001',
              status,
              invoice_no: 'INV/PST/202612/0007',
              customer_name: 'Pak Budi',
              return_value: '195000.00',
              requested_at: '2026-12-03T03:00:00.000Z',
            },
          ],
        }),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/sales/returns');
  await page.getByRole('button', { name: 'Terima barang RTJ/PST/202612/0001' }).click();
  await page.getByLabel('Layak jual Semen PC 50 kg').fill('2');
  await page.getByLabel('Rusak Semen PC 50 kg').fill('1');
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await page.getByRole('button', { name: 'Simpan penerimaan' }).click();
  await expect(page.getByText('Barang retur RTJ/PST/202612/0001 diterima.')).toBeVisible();
  await expect(page.locator('.status-badge', { hasText: 'Barang diterima' })).toBeVisible();
  expect(received).toEqual([
    {
      expected_version: 2,
      items: [
        { sales_return_item_id: itemId, condition: 'SELLABLE', qty: '2' },
        { sales_return_item_id: itemId, condition: 'DAMAGED', qty: '1' },
      ],
    },
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('RET-06 kasir menyelesaikan retur: potong utang lalu uang tunai dari laci', async ({
  page,
}) => {
  const returnId = '7e000000-0000-4000-8000-000000000060';
  const settled: unknown[] = [];
  let status = 'RECEIVED';
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'ret-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({
          ...profile,
          permissions: [...profile.permissions, 'return.sales.settle'],
        }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-returns/${returnId}/settle`) {
      settled.push(request.postDataJSON());
      status = 'SETTLED';
      return json(route, envelope({ document_no: 'RTJ/PST/202612/0004', status }));
    }
    if (path === `/api/v1/sales-returns/${returnId}/settlement`)
      return json(
        route,
        envelope({
          id: returnId,
          document_no: 'RTJ/PST/202612/0004',
          status,
          version_no: 4,
          invoice_no: 'INV/PST/202612/0009',
          return_value: '30000.00',
          invoice_owed: '10000.00',
          offset_amount: '10000.00',
          refund_amount: '20000.00',
          drawer: { id: '7e000000-0000-4000-8000-000000000061', document_no: 'KAS-7' },
          problem: null,
        }),
      );
    if (path === '/api/v1/sales-returns')
      return json(
        route,
        envelope({
          items: [
            {
              id: returnId,
              document_no: 'RTJ/PST/202612/0004',
              status,
              invoice_no: 'INV/PST/202612/0009',
              customer_name: 'Pak Budi',
              return_value: '30000.00',
              requested_at: '2026-12-03T03:00:00.000Z',
            },
          ],
        }),
      );
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/sales/returns');
  await page.getByRole('button', { name: 'Selesaikan RTJ/PST/202612/0004' }).click();
  await expect(
    page.getByText('Serahkan Rp 20.000 tunai kepada pelanggan setelah menyimpan.'),
  ).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await page.getByRole('button', { name: 'Selesaikan retur' }).click();
  await expect(page.getByText('Retur RTJ/PST/202612/0004 selesai.')).toBeVisible();
  await expect(page.locator('.status-badge', { hasText: 'Selesai' })).toBeVisible();
  expect(settled).toEqual([{ expected_version: 4 }]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
