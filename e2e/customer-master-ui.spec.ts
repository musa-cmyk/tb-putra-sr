import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
const company = '92000000-0000-4000-8000-000000000001',
  id = '92000000-0000-4000-8000-000000000002',
  typeId = '92000000-0000-4000-8000-000000000003';
async function fixture(page: Page, permitted = true, children: boolean | 'readonly' = false) {
  const context = { company_id: company, branch_id: null, warehouse_id: null, counter_id: null };
  let customer: Record<string, unknown> | null = null,
    type: Record<string, unknown> | null = null,
    commands = 0;
  let contacts: Record<string, unknown>[] = [],
    addresses: Record<string, unknown>[] = [];
  if (children) {
    type = {
      id: typeId,
      code: 'TEST',
      name: 'Synthetic type',
      active: true,
      version_no: 1,
      credit_allowed: false,
      default_payment_term_days: 0,
    };
    customer = {
      id,
      company_id: company,
      customer_type_id: typeId,
      customer_no: 'SYNTHETIC',
      name: 'Synthetic parent',
      alias: null,
      phone: null,
      email: null,
      tax_number: null,
      identity_number: null,
      active: true,
      version_no: 1,
      default_payment_term_days: 0,
    };
  }
  const permissions =
    children === 'readonly'
      ? ['master.customer.read', 'master.customer_type.read']
      : permitted
        ? [
            'master.customer.read',
            'master.customer.create',
            'master.customer.update',
            'master.customer_type.read',
            'master.customer_type.create',
            'master.customer_type.update',
          ]
        : [];
  if (children === true)
    for (const kind of ['contact', 'address'])
      for (const action of ['read', 'create', 'update'])
        permissions.push(`master.customer_${kind}.${action}`);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    const json = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({
          data,
          meta: { request_id: id, server_time: '2026-10-09T00:00:00Z', next_cursor: null },
        }),
      });
    if (path.startsWith('/api/v1/auth/'))
      return json({
        access_token: 'synthetic-browser-session',
        expires_at: '2099-01-01T00:00:00Z',
      });
    if (path === '/api/v1/me')
      return json({
        user: {
          id,
          username: 'customer-browser-fixture',
          account_status: 'ACTIVE',
          mfa_enabled: false,
        },
        permissions,
        roles: [],
        effective_scopes: [{ scope_type: 'COMPANY', scope_id: company, effect: 'ALLOW' }],
        session: { id, version_no: 1, mfa_level: 'NONE', context },
      });
    if (path === '/api/v1/me/contexts')
      return json({
        companies: [{ id: company, code: 'TEST', name: 'Customer browser fixture' }],
        branches: [],
        warehouses: [],
        counters: [],
        combinations: [context],
      });
    if (path === `/api/v1/customers/${id}/contacts`) return json(contacts);
    if (path === `/api/v1/customers/${id}/addresses`) return json(addresses);
    if (
      path.startsWith('/api/v1/customer-contacts') ||
      path.startsWith('/api/v1/customer-addresses')
    ) {
      const contact = path.startsWith('/api/v1/customer-contacts'),
        rows = contact ? contacts : addresses;
      if (request.method() === 'POST' || request.method() === 'PATCH') {
        expect(request.headers()['idempotency-key']).toBeTruthy();
        if (request.method() === 'PATCH') expect(request.headers()['if-match']).toBe('"v1"');
        const row = {
          ...(request.method() === 'PATCH' ? rows[0] : {}),
          ...(request.postDataJSON() as Record<string, unknown>),
          id: typeId,
          company_id: company,
          customer_id: id,
          active: true,
          version_no: request.method() === 'PATCH' ? 2 : 1,
        };
        if (contact) contacts = [row];
        else addresses = [row];
        commands++;
        return json(row, request.method() === 'POST' ? 201 : 200);
      }
      return json(rows);
    }
    if (path === '/api/v1/customer-types') {
      if (request.method() === 'POST') {
        expect(request.headers()['idempotency-key']).toBeTruthy();
        type = {
          id: typeId,
          company_id: company,
          ...(request.postDataJSON() as Record<string, unknown>),
          active: true,
          version_no: 1,
          credit_allowed: false,
          default_payment_term_days: 0,
        };
        commands++;
        return json(type, 201);
      }
      return json(type ? [type] : []);
    }
    if (path === '/api/v1/customers' && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      expect(body).not.toHaveProperty('credit_limit');
      expect(request.headers()['idempotency-key']).toBeTruthy();
      customer = {
        id,
        company_id: company,
        ...body,
        active: true,
        version_no: 1,
        tax_number: null,
        identity_number: null,
        default_payment_term_days: 0,
      };
      commands++;
      return json(customer, 201);
    }
    if (path === `/api/v1/customers/${id}`) {
      if (request.method() === 'PATCH') {
        expect(request.headers()['if-match']).toBeTruthy();
        customer = {
          ...customer,
          ...(request.postDataJSON() as Record<string, unknown>),
          version_no: 2,
        };
        commands++;
      }
      return json(customer);
    }
    if (path === '/api/v1/customers') return json(customer ? [customer] : []);
    return json({});
  });
  await page.goto('/login');
  await page.getByLabel('Username').fill('customer-browser-fixture');
  await page.getByLabel('Kata sandi', { exact: true }).fill('synthetic-browser-input');
  await page.getByRole('button', { name: 'Masuk', exact: true }).click();
  await expect(page).not.toHaveURL(/\/login$/);
  // A real login sets this CSRF cookie. Restore that browser-session boundary
  // in the synthetic HTTP fixture so full navigation can refresh normally.
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-customer-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
  return { commands: () => commands };
}
for (const width of [360, 390, 820, 1280])
  test(`Batch 1A.1 Customer type/create/detail/edit responsive and a11y ${width}px`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const state = await fixture(page);
    await page.goto('/master/customers');
    await expect(page.getByRole('heading', { name: 'Pelanggan', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Buat pelanggan', exact: true }).click();
    await expect(page.getByText(/Belum ada tipe aktif/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simpan', exact: true })).toBeDisabled();
    await page.locator('summary', { hasText: 'Tipe pelanggan' }).click();
    await page.getByLabel('Kode tipe').fill('TEST');
    await page.locator('#type_name').fill('Tipe pengujian');
    await page.getByRole('button', { name: 'Buat tipe', exact: true }).click();
    await expect(page.locator('#customer_type_id')).toContainText('Tipe pengujian');
    await page.getByLabel('Nomor pelanggan').fill('TEST-CUSTOMER');
    await page.getByLabel('Nomor pelanggan').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#customer_name')).toBeFocused();
    await page.locator('#customer_name').fill('Pelanggan pengujian');
    await page.getByLabel('Tipe pelanggan', { exact: true }).selectOption(typeId);
    await expect.poll(() => page.title()).not.toBe('');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await page.screenshot({ path: info.outputPath(`customer-form-${width}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Simpan', exact: true }).click();
    await page.getByRole('link', { name: 'Pelanggan pengujian', exact: true }).click();
    // Cold dev compilation can exceed the locator's five-second default.
    // Wait for the actual route without retrying a business command.
    await expect(page).toHaveURL(new RegExp(`/master/customers/${id}$`), { timeout: 15_000 });
    await expect(
      page.getByRole('heading', { name: 'Pelanggan pengujian', exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(/Piutang ada di menu Umur piutang/)).toBeVisible();
    await page.getByRole('button', { name: 'Ubah profil', exact: true }).click();
    await page.getByLabel('Alias', { exact: true }).fill('Alias pengujian');
    await page.getByRole('button', { name: 'Simpan', exact: true }).click();
    await expect(page.getByText('Alias pengujian', { exact: true })).toBeVisible();
    expect(state.commands()).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expect.poll(() => page.title()).not.toBe('');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: info.outputPath(`customer-detail-${width}.png`),
      fullPage: true,
    });
  });
test('Batch 1A.1 forbidden Customer workspace exposes no business data/action', async ({
  page,
}) => {
  const state = await fixture(page, false);
  await page.goto('/master/customers');
  await expect(page.getByText('Anda tidak memiliki izin untuk membuka halaman ini.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buat pelanggan' })).toHaveCount(0);
  expect(state.commands()).toBe(0);
});
for (const width of [360, 390, 820, 1280])
  for (const kind of ['contact', 'address'] as const)
    test(`Batch 1A.2 ${kind} create/edit responsive a11y ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      const state = await fixture(page, true, true);
      await page.goto(`/master/customers/${id}`);
      await expect(
        page.getByRole('heading', { name: 'Synthetic parent', exact: true }),
      ).toBeVisible();
      const panel = page.getByRole('region', {
        name: kind === 'contact' ? 'Kontak' : 'Alamat',
        exact: true,
      });
      await panel
        .getByRole('button', { name: kind === 'contact' ? 'Tambah kontak' : 'Tambah alamat' })
        .click();
      if (kind === 'contact') {
        await panel.getByLabel('Nama', { exact: true }).fill('Synthetic contact');
        await panel.getByLabel('Jabatan').fill('Synthetic position');
        await panel.getByLabel('Telepon', { exact: true }).fill('+62812345678');
        await panel.getByLabel('Kontak utama', { exact: true }).check();
      } else {
        await panel.getByLabel('Jenis alamat').selectOption('DELIVERY');
        await panel.getByLabel('Label alamat').fill('Synthetic delivery');
        await panel.getByLabel('Alamat lengkap').fill('Synthetic testing street');
        await panel.getByLabel('Lintang').fill('-6.1234567');
        await panel.getByLabel('Alamat default', { exact: true }).check();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await panel.getByRole('button', { name: 'Simpan', exact: true }).click();
      await expect(
        panel.getByRole('heading', {
          name: kind === 'contact' ? 'Synthetic contact' : 'Synthetic delivery',
          exact: true,
        }),
      ).toBeVisible();
      await panel
        .getByRole('button', {
          name: kind === 'contact' ? 'Ubah kontak' : 'Ubah alamat',
          exact: true,
        })
        .click();
      await panel
        .getByLabel(kind === 'contact' ? 'Jabatan' : 'Kota')
        .fill('Updated synthetic value');
      await panel.getByRole('button', { name: 'Simpan', exact: true }).click();
      await expect(panel.getByText('Updated synthetic value', { exact: true })).toBeVisible();
      expect(state.commands()).toBe(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await expect(page).toHaveTitle(/\S/);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`customer-${kind}-${width}.png`),
        fullPage: true,
      });
    });
test('Batch 1A.2 exact two-permission reviewer never fetches child data or offers mutation', async ({
  page,
}) => {
  const childRequests: string[] = [];
  page.on('request', (req) => {
    if (/\/(contacts|addresses|customer-contacts|customer-addresses)(\?|$)/.test(req.url()))
      childRequests.push(req.url());
  });
  const state = await fixture(page, true, 'readonly');
  await page.goto(`/master/customers/${id}`);
  await expect(page.getByRole('heading', { name: 'Synthetic parent', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Tambah kontak|Tambah alamat|Ubah profil/ }),
  ).toHaveCount(0);
  expect(childRequests).toEqual([]);
  expect(state.commands()).toBe(0);
});
