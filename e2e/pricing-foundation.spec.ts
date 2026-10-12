import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
const company = '97000000-0000-4000-8000-000000000001',
  id = '97000000-0000-4000-8000-000000000002',
  sku = '97000000-0000-4000-8000-000000000003',
  unit = '97000000-0000-4000-8000-000000000004';
async function fixture(page: Page, permitted = true, successor = false, contract = false) {
  let lists: Record<string, unknown>[] = [],
    items: Record<string, unknown>[] = [],
    sessionVersion = 1,
    pricingReads = 0;
  if (successor) {
    lists = [
      {
        id,
        company_id: company,
        code: 'SYNTHETIC',
        name: 'Synthetic price list',
        branch_id: null,
        customer_type_id: null,
        priority: 100,
        active: true,
        version_no: 1,
        effective_from: '2099-01-01T01:00:00.000Z',
        effective_to: null,
      },
    ];
    items = [
      {
        id: sku,
        company_id: company,
        price_list_id: id,
        sku_id: sku,
        unit_id: unit,
        selling_price: '12345678901234567.89',
        minimum_price: '10.00',
        active: true,
        version_no: 2,
        effective_from: '2099-01-01T02:00:00.000Z',
        effective_to: null,
        approval_status: 'APPROVED',
      },
    ];
  }
  const context = { company_id: company, branch_id: null, warehouse_id: null, counter_id: null };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname,
      method = request.method(),
      json = (data: unknown, status = 200) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          body: JSON.stringify({ data, meta: { request_id: id, next_cursor: null } }),
        });
    if (path.startsWith('/api/v1/auth/'))
      return json({ access_token: 'synthetic-pricing-e2e', expires_at: '2099-01-01T00:00:00Z' });
    if (path === '/api/v1/me/context') {
      expect(method).toBe('POST');
      expect(request.headers()['if-match']).toBe('"v1"');
      expect(request.headers()['idempotency-key']).toBeTruthy();
      sessionVersion++;
      return json({
        access_token: 'synthetic-pricing-context',
        expires_at: '2099-01-01T00:00:00Z',
      });
    }
    if (path === '/api/v1/me')
      return json({
        user: {
          id,
          username: 'pricing-browser-fixture',
          account_status: 'ACTIVE',
          mfa_enabled: false,
        },
        roles: [],
        permissions: permitted
          ? [
              'master.price_list.read',
              'master.price_list.create',
              'master.price_list.update',
              'master.product.read',
              'master.sku.read',
              'master.sku_unit.read',
              'master.customer_type.read',
              ...(contract ? ['master.customer.read'] : []),
            ]
          : [],
        effective_scopes: [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }],
        session: { id, version_no: sessionVersion, mfa_level: 'NONE', context },
      });
    if (path === '/api/v1/me/contexts')
      return json({
        companies: [{ id: company, code: 'TEST', name: 'Synthetic company' }],
        branches: [],
        warehouses: [],
        counters: [],
        combinations: [context],
      });
    if (path === '/api/v1/master/products') return json([{ id, name: 'Synthetic product' }]);
    if (path === `/api/v1/master/products/${id}/skus`)
      return json([{ id: sku, sku: 'SYNTHETIC-SKU' }]);
    if (path === `/api/v1/master/skus/${sku}/units`)
      return json({
        revisions: [
          {
            id: unit,
            unit_id: unit,
            unit_code: 'PCS',
            allow_sales: true,
            currently_effective: true,
          },
        ],
      });
    if (path === '/api/v1/customer-types') return json([]);
    if (path === '/api/v1/customers')
      return json([{ id: unit, name: 'Synthetic contract customer' }]);
    if (path.endsWith('/requests')) {
      expect(method).toBe('POST');
      expect(request.headers()['if-match']).toBe('"v1"');
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.postDataJSON()).toMatchObject({ reason: 'Synthetic reason' });
      const target = items.find((x) => path.includes(String(x.id)));
      if (target) {
        target.approval_status = 'PENDING';
        target.approval_request_id = id;
      }
      return json({ id, status: 'PENDING' }, 201);
    }
    if (path.endsWith('/items')) {
      if (method === 'POST') {
        expect(request.headers()['idempotency-key']).toBeTruthy();
        const body = request.postDataJSON() as Record<string, unknown>;
        expect(body).toMatchObject({
          selling_price: '12345678901234567.89',
          minimum_price: '10.00',
          sku_id: sku,
          unit_id: unit,
        });
        if (successor)
          expect(body).toMatchObject({
            supersedes_price_item_id: sku,
            supersedes_price_item_version_no: 2,
          });
        const created = {
          ...body,
          id: successor ? '97000000-0000-4000-8000-000000000005' : sku,
          company_id: company,
          price_list_id: id,
          active: false,
          version_no: 1,
        };
        items = successor ? [...items, created] : [created];
        return json(created, 201);
      }
      return json(items);
    }
    if (path === '/api/v1/price-lists') {
      if (method === 'POST') {
        expect(request.headers()['idempotency-key']).toBeTruthy();
        const body = request.postDataJSON() as Record<string, unknown>;
        expect(body).not.toHaveProperty('active');
        lists = [{ ...body, id, company_id: company, active: true, version_no: 1 }];
        return json(lists[0], 201);
      }
      pricingReads++;
      return json(lists);
    }
    return json([]);
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('pricing-browser-fixture');
  await page.getByLabel('Kata sandi', { exact: true }).fill('synthetic-browser-input');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  // Match the official session fixture: a complete browser navigation refreshes
  // through the CSRF cookie boundary, rather than bypassing session recovery.
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-pricing-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
  await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Konteks dan keamanan operasional' }),
  ).toBeVisible();
  await page.goto('/master/pricing');
  return { pricingReads: () => pricingReads };
}
async function accessible(page: Page) {
  await expect.poll(() => page.title()).toBe('TB Putra SR Operations');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('main *')]
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.right > innerWidth + 1;
        })
        .map((el) => el.tagName),
    ),
  ).toEqual([]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}
test('Pricing scoped draft and F0-B proposal workspace desktop/mobile', async ({ page }, info) => {
  await fixture(page);
  await expect(page.getByText('Belum ada daftar harga.')).toBeVisible();
  await page.getByRole('button', { name: 'Buat daftar harga' }).click();
  await page.getByLabel('Kode', { exact: true }).fill('SYNTHETIC');
  await page.getByLabel('Nama', { exact: true }).fill('Synthetic price list');
  await page.getByLabel('Priority konfigurasi').fill('100');
  await page.getByLabel('Berlaku mulai').fill('2099-01-01T08:00');
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic price list' })).toBeVisible();
  await accessible(page);
  await page.getByRole('button', { name: 'Lihat item' }).click();
  await page.getByRole('button', { name: 'Tambah item harga' }).click();
  await page.getByRole('combobox', { name: 'Produk', exact: true }).selectOption(id);
  await page.getByRole('combobox', { name: 'SKU', exact: true }).selectOption(sku);
  await page.getByRole('combobox', { name: 'Satuan penjualan', exact: true }).selectOption(unit);
  await page
    .getByLabel('Harga jual (decimal 2 digit)', { exact: true })
    .fill('12345678901234567.89');
  await page.getByLabel('Harga minimum (decimal 2 digit)', { exact: true }).fill('10.00');
  await page.getByLabel('Berlaku mulai').fill('2099-01-01T09:00');
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByText('12345678901234567.89', { exact: true })).toBeVisible();
  await expect(page.getByRole('article').locator('.status-badge')).toContainText('Belum aktif');
  await page.getByLabel('Alasan perubahan').fill('Synthetic reason');
  await page.getByRole('button', { name: 'Ajukan approval' }).click();
  await expect(
    page.getByText('Pengajuan tersimpan; harga belum aktif.', { exact: false }),
  ).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: info.outputPath('pricing-workspace.png'), fullPage: true });
});
test('Pricing forbidden direct route has no protected price leakage', async ({ page }) => {
  const state = await fixture(page, false);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('izin');
  await expect(page.getByRole('button', { name: 'Buat daftar harga' })).toHaveCount(0);
  await accessible(page);
  expect(state.pricingReads()).toBe(0);
});
test('Pricing empty state remains responsive and accessible', async ({ page }, info) => {
  await fixture(page);
  await expect(page.getByText('Belum ada daftar harga.')).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: info.outputPath('pricing-tablet.png'), fullPage: true });
});

test('Customer contract authoring and detail retain canonical identity on every viewport', async ({
  page,
}, info) => {
  await fixture(page, true, false, true);
  await expect(page.getByText('Belum ada daftar harga.')).toBeVisible();
  await page.getByRole('button', { name: 'Buat daftar harga' }).click();
  await page.getByLabel('Kode', { exact: true }).fill('SYNTHETIC-CONTRACT');
  await page.getByLabel('Nama', { exact: true }).fill('Synthetic customer contract');
  await page.getByLabel(/Priority konfigurasi/).fill('100');
  await page.getByRole('combobox', { name: 'Pelanggan kontrak (opsional)' }).selectOption(unit);
  await page.getByLabel('Referensi kontrak').fill('SYNTHETIC-REFERENCE');
  await page.getByLabel('Berlaku mulai').fill('2099-01-01T08:00');
  await expect(page.getByRole('combobox', { name: 'Tipe pelanggan' })).toBeDisabled();
  await accessible(page);
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic customer contract' })).toBeVisible();
  await page.getByRole('button', { name: 'Lihat item' }).click();
  await expect(page.getByText('Sumber harga: Kontrak pelanggan')).toBeVisible();
  await expect(page.getByText(/Referensi kontrak: SYNTHETIC-REFERENCE/)).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: info.outputPath('pricing-customer-contract.png'), fullPage: true });
});

test('Approved price successor retains history and pending state on every viewport', async ({
  page,
}, info) => {
  await fixture(page, true, true);
  await page.getByRole('button', { name: 'Lihat item' }).click();
  await page.getByRole('button', { name: 'Buat versi pengganti' }).click();
  await expect(page.getByRole('combobox', { name: 'SKU', exact: true })).toHaveCount(0);
  await page.getByLabel('Berlaku mulai').fill('2099-01-01T10:00');
  await accessible(page);
  await page.getByRole('button', { name: 'Simpan', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(2);
  const draft = page.getByRole('article').filter({ hasText: 'Buat versi pengganti: ' + sku });
  await expect(draft.locator('.status-badge')).toContainText('Belum aktif');
  await page.getByLabel('Alasan perubahan').fill('Synthetic reason');
  await draft.getByRole('button', { name: 'Ajukan approval' }).click();
  await expect(draft).toContainText('PENDING');
  await expect(draft.getByRole('button', { name: 'Ubah draf' })).toBeDisabled();
  await expect(draft.getByRole('button', { name: 'Ajukan approval' })).toBeDisabled();
  await expect(page.getByRole('article').filter({ hasText: 'v2 APPROVED' })).toHaveCount(1);
  await accessible(page);
  await page.screenshot({ path: info.outputPath('pricing-successor.png'), fullPage: true });
});
