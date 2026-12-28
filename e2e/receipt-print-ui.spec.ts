import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// PRINT-01 (Owner decisions 2026-11-19: NEXT-01, NEXT-03 thermal 80 mm).
const companyId = '76000000-0000-4000-8000-000000000001';
const orderId = '76000000-0000-4000-8000-000000000002';

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '76000000-0000-4000-8000-000000000099',
      server_time: '2026-11-22T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: orderId, username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['sales.order.read', 'sales.invoice.print'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '76000000-0000-4000-8000-000000000003',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
const receipt = {
  print_id: '76000000-0000-4000-8000-000000000004',
  copy_no: 1,
  reprint: false,
  layout: 'THERMAL_80',
  printed_at: '2026-11-22T03:00:00.000Z',
  printed_by: 'Kasir Satu',
  store: {
    company_name: 'TB Putra SR',
    branch_name: 'Toko Pusat',
    address_lines: ['Jl. Esemka, Dusun II', 'Demangan, Sambi', 'Kabupaten Boyolali, Jawa Tengah'],
    phone: '0271-555-010',
  },
  invoice: {
    id: '76000000-0000-4000-8000-000000000005',
    document_no: 'INV/PST/202611/0007',
    order_no: 'SO/PST/202611/0007',
    posted_at: '2026-11-22T02:59:00.000Z',
    cashier: 'Kasir Satu',
    customer_name: null,
  },
  lines: [
    {
      line_no: 1,
      description: 'Semen PC 50 kg',
      qty: '2',
      unit: 'SAK',
      unit_price: '65000.00',
      discount_amount: '0.00',
      line_total: '130000.00',
    },
    {
      line_no: 2,
      description: 'Paku 5 cm',
      qty: '1.5',
      unit: 'KG',
      unit_price: '22000.00',
      discount_amount: '1000.00',
      line_total: '32000.00',
    },
  ],
  totals: {
    lines_total: '162000.00',
    adjustment: '0.00',
    tax: '0.00',
    total: '162000.00',
    paid: '162000.00',
    remaining: '0.00',
  },
  payments: [
    {
      method_name: 'Tunai',
      method_type: 'CASH',
      amount: '162000.00',
      tendered: '200000.00',
      change: '38000.00',
      reference_no: null,
    },
  ],
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('kasir');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  // A real login sets this CSRF cookie; restore it so a full navigation can refresh the session.
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-print-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('PRINT-01 struk 80 mm dicetak hanya setelah tombol ditekan dan dapat diakses', async ({
  page,
}, info) => {
  let prints = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'print-token', expires_at: '2026-11-23T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-orders/${orderId}/receipt-prints`) {
      prints += 1;
      expect(route.request().headers()['idempotency-key']).toBeTruthy();
      return json(route, envelope(receipt), 201);
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await page.addInitScript(() => {
    window.print = () => {
      (window as unknown as { printed: number }).printed =
        ((window as unknown as { printed?: number }).printed ?? 0) + 1;
    };
  });
  await signIn(page);
  await page.goto(`/sales/orders/${orderId}/print`);
  await expect(page.getByRole('heading', { name: 'Cetak struk' })).toBeVisible();
  expect(prints).toBe(0);

  await page.getByRole('button', { name: 'Cetak struk', exact: true }).click();
  const paper = page.getByTestId('receipt-80mm');
  await expect(paper).toBeVisible();
  await expect(paper.getByText('ASLI')).toBeVisible();
  await expect(paper.getByText('Rp 162.000')).toBeVisible();
  await expect(paper.getByText('38.000')).toBeVisible();
  expect(prints).toBe(1);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed?: number }).printed))
    .toBe(1);

  // 80 mm paper (≈ 302 CSS px): the preview on screen is the paper itself, margin included.
  const box = await paper.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(303);
  // PRINT-02: the logo was loaded when the dialog opened, and the page is as long as the receipt.
  const logo = paper.locator('img');
  expect(await logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(
    true,
  );
  expect(
    await page.evaluate(() =>
      [...document.head.querySelectorAll('style')].map((s) => s.textContent).join(''),
    ),
  ).toMatch(/@page\{size:80mm \d+mm;margin:0\}/u);

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  // Print preview: only the receipt is visible on an 80 mm page.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'Cetak struk' })).toBeHidden();
  await expect(paper).toBeVisible();
  // Same size on paper as on screen, starting at the top left, with nothing after it.
  const printed = await paper.boundingBox();
  expect(printed!.x).toBe(0);
  expect(printed!.y).toBe(0);
  expect(await page.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(
    Math.ceil(printed!.height) + 1,
  );
  if (info.project.name === 'desktop')
    await paper.screenshot({ path: info.outputPath('receipt-80mm.png') });
});
