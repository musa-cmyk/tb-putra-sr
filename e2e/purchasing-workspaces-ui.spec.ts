import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openPrimaryNav } from './helpers/navigation';

// Browser-only fixtures: no request reaches the active business database.
const company = '79000000-0000-4000-8000-000000000001';
const id = '79000000-0000-4000-8000-000000000002';
const line = '79000000-0000-4000-8000-000000000003';
const permissions = [
  ...['master.supplier', 'master.supplier_contact', 'master.sku_receipt_policy'].flatMap((prefix) =>
    ['read', 'create', 'update', 'deactivate'].map((action) => `${prefix}.${action}`),
  ),
  ...['read', 'create', 'update', 'submit', 'send', 'cancel', 'close'].map(
    (action) => `purchase.order.${action}`,
  ),
  ...['read', 'create', 'post', 'reverse'].map((action) => `purchase.receipt.${action}`),
  'payable.invoice.read',
  'payable.invoice.create',
  'master.product.read',
  'master.sku.read',
  'master.sku_unit.read',
  'approval.request.read',
];
async function openWorkspace(page: Page, path: string) {
  if (new URL(page.url()).pathname === path) return;
  // Use real app navigation: the login fixture intentionally has no persistent cookie.
  if (path.endsWith(`/${id}`)) await openWorkspace(page, path.slice(0, -(id.length + 1)));
  // The overview link lives in the primary navigation, which is a drawer on narrow screens.
  if (path === '/purchasing') await openPrimaryNav(page);
  await page.locator(`a[href="${path}"]`).first().click();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
}
async function fixture(page: Page, allowed = permissions) {
  let receiptStatus = 'DRAFT';
  let receiptVersion = 1;
  const writes: Array<{ path: string; body: Record<string, unknown>; key?: string }> = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const respond = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({
          data,
          meta: { request_id: id, server_time: '2026-10-09T00:00:00Z' },
        }),
      });
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return respond({
        access_token: 'playwright-p07-fixture',
        expires_at: '2099-01-01T00:00:00Z',
      });
    const context = { company_id: company, branch_id: null, warehouse_id: null, counter_id: null };
    if (path === '/api/v1/me')
      return respond({
        user: { id, username: 'p07-fixture', account_status: 'ACTIVE', mfa_enabled: false },
        permissions: allowed,
        roles: [],
        effective_scopes: [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }],
        session: { id, version_no: 1, mfa_level: 'NONE', context },
      });
    if (path === '/api/v1/me/contexts')
      return respond({
        companies: [{ id: company, code: 'TEST', name: 'Browser fixture' }],
        branches: [],
        warehouses: [{ id, name: 'Fixture warehouse' }],
        counters: [],
        combinations: [context],
      });
    if (request.method() === 'POST' || request.method() === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>;
      const key = request.headers()['idempotency-key'];
      expect(key).toBeTruthy();
      expect(request.headers()['x-company-id']).toBe(company);
      writes.push({ path, body, key });
      if (path.endsWith('/post')) {
        expect(body.expected_version).toBe(1);
        expect(request.headers()['if-match']).toBe('"v1"');
        receiptStatus = 'POSTED';
        receiptVersion = 2;
      }
      return respond({ id, status: receiptStatus, version_no: receiptVersion }, 201);
    }
    if (path === '/api/v1/master/products') return respond([{ id, name: 'Fixture product' }]);
    if (path.endsWith('/skus')) return respond([{ id: line, sku: 'FIXTURE-SKU' }]);
    if (path.endsWith('/units'))
      return respond({
        revisions: [
          {
            id,
            unit_code: 'PCS',
            conversion_to_base: '1.0000',
            allow_purchase: true,
            currently_effective: true,
          },
        ],
      });
    if (path.endsWith('/receipt-policies'))
      return respond({
        items: [
          {
            id,
            version_no: 1,
            active: true,
            batch_required: false,
            expiry_required: false,
            effective_from: '2020-01-01T00:00:00Z',
            effective_to: null,
            currently_effective: true,
          },
        ],
      });
    if (path.endsWith('/options'))
      return respond({
        reasons: [
          {
            id,
            code: 'TEST',
            name: 'Fixture correction',
            requires_note: true,
            requires_attachment: false,
          },
        ],
        locations: [{ id, name: 'Fixture location', location_type: 'WAREHOUSE' }],
      });
    const supplier = {
      id,
      supplier_no: 'TEST-SUPPLIER',
      name: 'Fixture supplier',
      version_no: 2,
      active: true,
      phone: '021-0000',
      email: 'fixture@example.invalid',
      address_json: { address: 'Browser fixture' },
      default_payment_term_days: 14,
      contacts: [
        {
          id: line,
          name: 'Fixture contact',
          phone: '021-0001',
          email: 'contact@example.invalid',
          role_title: 'Receiving',
          version_no: 1,
          active: true,
          is_primary: true,
        },
      ],
    };
    const order = {
      id,
      document_no: 'TEST-P07-PO',
      status: 'APPROVED',
      version_no: 2,
      supplier_id: id,
      warehouse_id: id,
      currency_code: 'IDR',
      grand_total: '100.00',
      supplier_snapshot_json: { name: 'Frozen supplier' },
      lines: [
        {
          id: line,
          sku_id: line,
          sku_unit_id: id,
          unit_id: id,
          description_snapshot: 'Frozen item',
          qty: '10.0000',
          qty_base: '10.0000',
          conversion_to_base: '1.0000',
          unit_price: '10.00',
          discount_amount: '0.00',
          tax_amount: '0.00',
          line_total: '100.00',
          received_qty_base_cache: '0.0000',
          remaining_qty_base: '10.0000',
        },
      ],
      receipt_history: [],
      sent_evidence: [],
    };
    const receipt = {
      id,
      document_no: 'TEST-P07-GR',
      status: receiptStatus,
      version_no: receiptVersion,
      supplier_id: id,
      warehouse_id: id,
      purchase_order_id: id,
      inventory_posting_id: receiptStatus === 'POSTED' ? 'FIXTURE-POSTING' : null,
      lines: [
        {
          id: line,
          purchase_order_item_id: line,
          sku_id: line,
          unit_id: id,
          accepted_qty_base: '8.0000',
          rejected_qty_base: '2.0000',
          remaining_reversible_qty: '8.0000',
          stock_location_id: id,
          condition: 'GOOD',
          batch_no: 'FIXTURE-BATCH',
          expiry_date: '2030-01-01',
        },
      ],
      reversal_history: [],
      discrepancies: [
        {
          id: line,
          category: 'REJECTED_AT_DOCK',
          quantity_base: '2.0000',
          evidence_reference: 'FIXTURE-EVIDENCE',
        },
      ],
    };
    const invoice = {
      id,
      supplier_invoice_no: 'TEST-P07-INVOICE',
      version_no: 1,
      status: 'DRAFT',
      match_status: 'MISMATCH',
      original_amount: '100.00',
      match_facts_json: [
        {
          goods_receipt_item_id: line,
          commercial_verified: false,
          prior_invoiced_qty_base: '0.0000',
          net_receivable_qty_base: '8.0000',
          match_variance_amount: '20.00',
        },
      ],
      lines: [
        {
          id: line,
          goods_receipt_item_id: line,
          qty_base: '8.0000',
          unit_price: '12.50',
          tax_amount: '0.00',
        },
      ],
    };
    const resources: Record<string, unknown> = {
      '/api/v1/master/suppliers': supplier,
      '/api/v1/purchase-orders': order,
      '/api/v1/goods-receipts': receipt,
      '/api/v1/supplier-invoices': invoice,
    };
    // NOTIF-01: the top-bar bell reads the reviewer's open approvals.
    if (path === '/api/v1/approval-requests' && request.method() === 'GET')
      return respond({ items: [], next_cursor: null });
    for (const [base, document] of Object.entries(resources)) {
      if (path === base) return respond({ items: [document], next_cursor: null });
      if (path === `${base}/${id}`) return respond(document);
    }
    throw new Error(`Unexpected fixture API route: ${request.method()} ${path}`);
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('p07-fixture');
  await page.getByLabel('Kata sandi', { exact: true }).fill('browser-fixture-only');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  return writes;
}

for (const width of [1280, 820, 390]) {
  test(`P07 workspaces and forms responsive/a11y at ${width}px`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    async function capture(name: string) {
      await expect(page).toHaveTitle(/TB Putra SR/);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBeTruthy();
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), fullPage: true });
    }
    for (const [route, heading] of [
      ['/purchasing', 'Pembelian'],
      ['/purchasing/suppliers', 'Pemasok'],
      [`/purchasing/suppliers/${id}`, 'Fixture supplier'],
      ['/purchasing/orders', 'Pesanan pembelian (PO)'],
      [`/purchasing/orders/${id}`, 'TEST-P07-PO'],
      ['/purchasing/receiving', 'Antrean penerimaan'],
      ['/purchasing/goods-receipts', 'Penerimaan barang (GR)'],
      [`/purchasing/goods-receipts/${id}`, 'TEST-P07-GR'],
      ['/purchasing/invoices', 'Tagihan pemasok'],
      [`/purchasing/invoices/${id}`, 'Tagihan pemasok'],
    ]) {
      await openWorkspace(page, route!);
      await expect(page.getByRole('heading', { name: heading!, exact: true })).toBeVisible();
      if (route?.endsWith('/orders') || route?.endsWith('/receiving'))
        await expect(page.getByRole('link', { name: 'TEST-P07-PO', exact: true })).toBeVisible();
      if (route?.endsWith('/goods-receipts'))
        await expect(page.getByRole('link', { name: 'TEST-P07-GR', exact: true })).toBeVisible();
      if (route?.includes('/invoices'))
        await expect(
          page.getByText(route.endsWith('/invoices') ? 'TEST-P07-INVOICE' : 'MISMATCH', {
            exact: true,
          }),
        ).toBeVisible();
      if (route !== '/purchasing')
        await expect(page.getByRole('navigation', { name: 'Workspace Purchasing' })).toBeVisible();
      if (route?.endsWith('/suppliers')) {
        await expect(
          page.getByRole('link', { name: 'Fixture supplier', exact: true }),
        ).toBeVisible();
        await capture('suppliers');
        await page.getByRole('button', { name: 'Buat konsep' }).click();
        await expect(page.getByLabel('Nama pemasok')).toBeVisible();
      }
      await capture(route!.replaceAll('/', '-'));
    }
    await openWorkspace(page, '/purchasing/receipt-policies');
    await page.getByRole('combobox', { name: 'Produk', exact: true }).selectOption(id);
    await page.getByRole('combobox', { name: 'SKU', exact: true }).selectOption(line);
    await expect(page.getByText('Efektif menurut server')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Batch wajib', exact: true })).toHaveValue('');
    await capture('receipt-policy');
  });
}

test('P07 supplier create/contact update, receiving draft, posting and explicit policy commands', async ({
  page,
}) => {
  const writes = await fixture(page);
  await openWorkspace(page, '/purchasing');
  await openWorkspace(page, '/purchasing/suppliers');
  await page.getByRole('button', { name: 'Buat konsep' }).click();
  await page.getByLabel('Kode pemasok').fill('TEST-NEW');
  await page.getByLabel('Nama pemasok').fill('New fixture supplier');
  await page.getByLabel('Alamat').fill('Browser fixture address');
  await page.getByLabel('Termin pembayaran (hari)').fill('14');
  await page.getByRole('button', { name: 'Simpan konsep' }).click();
  await expect
    .poll(() => writes.filter((write) => write.path === '/api/v1/master/suppliers').length)
    .toBe(1);
  await openWorkspace(page, `/purchasing/suppliers/${id}`);
  await page.getByRole('button', { name: 'Edit kontak' }).click();
  await page.getByLabel('Nama kontak').fill('Updated fixture contact');
  await page.getByRole('button', { name: 'Simpan kontak' }).click();
  await expect
    .poll(() => writes.filter((write) => write.path.endsWith(`/contacts/${line}`)).length)
    .toBe(1);
  await openWorkspace(page, `/purchasing/orders/${id}`);
  await page.getByRole('button', { name: 'Buat penerimaan' }).click();
  await expect(page.getByLabel('PO asal (kosong hanya untuk non-PO berizin)')).toHaveValue(id);
  await expect(page.getByRole('combobox', { name: 'SKU', exact: true })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Satuan pembelian' })).toBeDisabled();
  expect(writes.filter((write) => write.path === '/api/v1/goods-receipts')).toHaveLength(0);
  await openWorkspace(page, `/purchasing/goods-receipts/${id}`);
  await expect(page.getByText('FIXTURE-POSTING', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /Bukukan penerimaan/ }).click();
  await expect(page.getByText('FIXTURE-POSTING', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bukukan penerimaan/ })).toHaveCount(0);
  expect(writes.filter((write) => write.path.endsWith('/post'))).toHaveLength(1);
  await openWorkspace(page, '/purchasing/receipt-policies');
  await page.getByRole('combobox', { name: 'Produk', exact: true }).selectOption(id);
  await page.getByRole('combobox', { name: 'SKU', exact: true }).selectOption(line);
  await page.getByRole('combobox', { name: 'Batch wajib', exact: true }).selectOption('false');
  await page
    .getByRole('combobox', { name: 'Kedaluwarsa wajib', exact: true })
    .selectOption('false');
  await page.getByLabel(/Berlaku mulai/).fill('2031-01-01T00:00:00Z');
  await page.getByRole('button', { name: 'Simpan aturan' }).click();
  await expect
    .poll(() => writes.filter((write) => write.path.endsWith('/receipt-policies')).length)
    .toBe(1);
  expect(writes.at(-1)?.body).toEqual({
    batch_required: false,
    expiry_required: false,
    effective_from: '2031-01-01T00:00:00Z',
    effective_to: null,
  });
});

test('P07 reader sees canonical history and matching but no commands or financial posting', async ({
  page,
}) => {
  const writes = await fixture(
    page,
    permissions.filter((permission) => permission.endsWith('.read')),
  );
  await openWorkspace(page, '/purchasing');
  await openWorkspace(page, `/purchasing/orders/${id}`);
  await expect(page.getByText('Frozen supplier', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buat penerimaan' })).toHaveCount(0);
  await openWorkspace(page, `/purchasing/invoices/${id}`);
  await expect(page.getByText('MISMATCH', { exact: true })).toBeVisible();
  await expect(page.getByText(/belum sesuai/)).toBeVisible();
  // Read-only: no AP-01 post or approval request action.
  await expect(
    page.getByRole('button', { name: /Bukukan jadi hutang|Ajukan ke Pemeriksa/ }),
  ).toHaveCount(0);
  expect(writes).toHaveLength(0);
});
