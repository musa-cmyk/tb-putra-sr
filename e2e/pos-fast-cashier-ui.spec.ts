import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// POS-FAST-01 (Owner 2026-12-16): Kasir cepat — search, category chips and product cards on one
// screen; the cart saves itself as a draft (server total), then Bayar runs the quick cash chain.
const u = (n: number) => `7a000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = u(1),
  branchId = u(2),
  warehouseId = u(3),
  counterId = u(4),
  locationId = u(5),
  orderId = u(6),
  invoiceId = u(7),
  receiptId = u(8),
  lineId = u(9),
  methodId = u(10),
  umumId = u(11);

const envelope = (data: unknown) => ({
  data,
  meta: { request_id: u(99), server_time: '2026-12-16T03:00:00.000Z' },
});
const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

const profile = {
  user: { id: u(20), username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: [
    'sales.order.create',
    'sales.order.read',
    'sales.order.update',
    'sales.order.confirm',
    'sales.order.post',
    'payment.receipt.create',
    'payment.receipt.post',
  ],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: u(21),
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
const products = [
  ['Semen Tiga Roda 40 kg', 'SAK', 'Semen', '62000.00', '8991001'],
  ['Semen putih 1 kg', 'KG', 'Semen', '9000.00', null],
  ['Paku 5 cm', 'KG', 'Paku dan baut', '22000.00', null],
  ['Baut 10 mm', 'PCS', 'Paku dan baut', '1500.00', null],
  ['Cat tembok putih 5 kg', 'GLN', 'Cat', '95000.00', null],
  ['Kuas 3 inci', 'PCS', 'Cat', '12000.00', null],
  ['Pipa PVC 1/2 inci', 'BTG', 'Pipa', '28000.00', null],
  ['Lem pipa', 'PCS', 'Pipa', '8000.00', null],
] as const;
const items = products.map(([name, unit, category, price, barcode], i) => ({
  option_id: u(100 + i),
  company_id: companyId,
  branch_id: branchId,
  sku_id: u(200 + i),
  sku: 'TB-' + String(i + 1).padStart(3, '0'),
  product_name: name,
  unit_id: u(300 + i),
  unit_code: unit,
  unit_scale: 0,
  sku_unit_revision: 1,
  conversion_to_base: '1',
  stock_location_id: locationId,
  location_name: 'Rak utama',
  available_qty: '40.0000',
  barcode,
  barcode_target: barcode ? 'SKU' : null,
  association_state: 'CURRENT',
  active: true,
  sales_enabled: true,
  category_id: u(400 + products.findIndex((p) => p[2] === category)),
  category_name: category,
  reference_price: price,
  price_available: true,
  unavailable_reason: null,
}));
const lookup = {
  items,
  next_cursor: null,
  source_fingerprint: 'fast-1',
  data_as_of: '2026-12-16T03:00:00Z',
  context: {
    company_id: companyId,
    branch_id: branchId,
    warehouse_id: warehouseId,
    counter_id: counterId,
    actor_id: u(20),
    session_id: u(21),
    session_epoch: 1,
    stock_location_ids: [locationId],
    projection_key: 'fast',
  },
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
      value: 'synthetic-fast-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('POS-FAST-01 kasir cepat: klik produk, total dari server, bayar tunai, kembalian', async ({
  page,
}, info) => {
  const commands: string[] = [];
  let lines: { sku_id: string; unit_id: string; qty: string }[] = [];
  let version = 1;
  let status = 'DRAFT';
  const total = () =>
    lines.reduce(
      (sum, line) =>
        sum +
        Number(items.find((i) => i.sku_id === line.sku_id)!.reference_price) * Number(line.qty),
      0,
    );
  const money = (n: number) => `${n}.00`;
  const order = () => ({
    id: orderId,
    document_no: 'SO/PST/202612/0001',
    status,
    version_no: version,
    subtotal: money(total()),
    discount_total: '0.00',
    tax_total: '0.00',
    fee_total: '0.00',
    rounding_adjustment: '0.00',
    grand_total: money(total()),
    customer_id:
      status === 'DRAFT' && commands.every((c) => c !== 'patch-customer') ? null : umumId,
    fulfillment_type: 'PICKUP',
    settlement_intent: commands.includes('patch-customer') ? 'CASH' : null,
    items: lines.map((line, i) => ({ id: u(500 + i), ...line })),
  });
  const cashDraft = (posted: boolean) => ({
    id: receiptId,
    branch_id: branchId,
    counter_id: counterId,
    customer_id: umumId,
    document_no: 'KW/PST/202612/0001',
    status: posted ? 'POSTED' : 'DRAFT',
    version_no: posted ? 2 : 1,
    total_amount: money(total()),
    invoice: { id: invoiceId, document_no: 'INV/PST/202612/0001', version_no: 1 },
    method: { id: methodId, code: 'CASH', name: 'Tunai', type: 'CASH' },
    draft_post_intent: {
      expected_version: 1,
      cash_tenders: [
        {
          payment_line_id: lineId,
          tendered_amount: '200000.00',
          change_amount: money(200000 - total()),
        },
      ],
      allocations: [
        { payment_line_id: lineId, sales_invoice_id: invoiceId, amount: money(total()) },
      ],
    },
    reference_no: null,
    verification_status: 'CASH_DIRECT_POST_SLICE',
    allocations: posted
      ? [{ payment_line_id: lineId, sales_invoice_id: invoiceId, amount: money(total()) }]
      : [],
    posting: posted
      ? { id: u(12), tendered_amount: '200000.00', change_amount: money(200000 - total()) }
      : null,
    permitted_actions: posted ? [] : ['post'],
    coverage: 'CASH_INVOICE_DRAFT_SLICE',
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'fast-token', expires_at: '2026-12-17T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === '/api/v1/pos/items') return json(route, envelope(lookup));
    if (path === '/api/v1/sales-orders' && method === 'POST') {
      lines = (request.postDataJSON() as { items: typeof lines }).items;
      commands.push('create');
      return json(route, envelope(order()), 201);
    }
    if (path === `/api/v1/sales-orders/${orderId}` && method === 'PATCH') {
      const body = request.postDataJSON() as { items?: typeof lines; customer_id?: string };
      if (body.items) {
        lines = body.items.map(({ sku_id, unit_id, qty }) => ({ sku_id, unit_id, qty }));
        commands.push('update');
      } else commands.push('patch-customer');
      version += 1;
      return json(route, envelope(order()));
    }
    if (path === `/api/v1/sales-orders/${orderId}`) return json(route, envelope(order()));
    if (path.endsWith('/customer-options'))
      return json(route, envelope([{ id: umumId, customer_no: 'UMUM' }]));
    if (path === '/api/v1/cash-sessions')
      return json(
        route,
        envelope(url.searchParams.get('status') === 'OPEN' ? [{ id: u(13) }] : []),
      );
    if (path === `/api/v1/sales-orders/${orderId}/confirm`) {
      commands.push('confirm');
      status = 'CONFIRMED';
      version += 1;
      return json(route, envelope(order()));
    }
    if (path === `/api/v1/sales-orders/${orderId}/post`) {
      commands.push('post');
      status = 'POSTED';
      return json(
        route,
        envelope({
          grand_total: money(total()),
          invoice: { id: invoiceId, document_no: 'INV/PST/202612/0001' },
        }),
      );
    }
    if (path === '/api/v1/payment-receipts' && method === 'POST') {
      commands.push('cash-draft');
      return json(route, envelope(cashDraft(false)), 201);
    }
    if (path === `/api/v1/payment-receipts/${receiptId}/post`) {
      commands.push('cash-post');
      return json(
        route,
        envelope({
          id: receiptId,
          branch_id: branchId,
          customer_id: umumId,
          posting_id: u(12),
          status: 'POSTED',
          version_no: 2,
          total_amount: money(total()),
          unallocated_amount: '0.00',
        }),
      );
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto('/pos');
  const search = page.getByLabel('Cari atau scan barang (F2)');
  await expect(search).toBeVisible();
  await expect(page.getByRole('button', { name: 'Kasir cepat' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByRole('button', { name: 'Tambah Semen Tiga Roda 40 kg SAK' }).click();
  await page.getByRole('button', { name: 'Tambah Semen Tiga Roda 40 kg SAK' }).click();
  await page.getByRole('button', { name: 'Paku dan baut', exact: true }).click();
  await page.getByRole('button', { name: 'Tambah Paku 5 cm KG' }).click();
  await search.fill('8991001');
  await search.press('Enter');
  await expect(page.getByLabel('Jumlah Semen Tiga Roda 40 kg SAK')).toHaveValue('3');
  await expect(page.getByTestId('fast-total')).toHaveText('Rp208.000');
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('kasir-cepat-keranjang.png'), fullPage: true });

  await page.getByRole('button', { name: 'Kurangi Semen Tiga Roda 40 kg SAK' }).click();
  await expect(page.getByTestId('fast-total')).toHaveText('Rp146.000');
  await page.getByRole('button', { name: 'Rp200.000' }).click();
  await page.keyboard.press('F9');
  await expect(page.getByText('Kembalian')).toBeVisible();
  await expect(page.getByText('Rp54.000')).toBeVisible();
  expect(commands.filter((c) => c !== 'update')).toEqual([
    'create',
    'patch-customer',
    'confirm',
    'post',
    'cash-draft',
    'cash-post',
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('kasir-cepat-selesai.png'), fullPage: true });
  await page.getByRole('button', { name: 'Transaksi baru' }).click();
  await expect(page.getByText('Belum ada barang.')).toBeVisible();
  await expect(search).toBeFocused();
});
