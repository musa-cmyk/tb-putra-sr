import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

// DLV-02b (Owner decision DLV-03): the warehouse cuts a partial surat jalan from a posted
// delivery sale, opens it, then cancels it while it is still WAITING. Synthetic data only.
const companyId = '7d000000-0000-4000-8000-000000000001';
const orderId = '7d000000-0000-4000-8000-000000000002';
const lineId = '7d000000-0000-4000-8000-000000000003';
const addressId = '7d000000-0000-4000-8000-000000000004';
const deliveryId = '7d000000-0000-4000-8000-000000000005';
const reasonId = '7d000000-0000-4000-8000-000000000006';
// The form refuses past dates (Asia/Jakarta), so the test always schedules for tomorrow.
const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(
  new Date(Date.now() + 24 * 60 * 60 * 1000),
);

function envelope(data: unknown) {
  return {
    data,
    meta: {
      request_id: '7d000000-0000-4000-8000-000000000099',
      server_time: '2026-11-26T03:00:00.000Z',
    },
  };
}
async function json(route: Route, data: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
}
const profile = {
  user: { id: orderId, username: 'gudang', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['delivery.order.read', 'delivery.order.create', 'delivery.order.update'],
  roles: [],
  effective_scopes: [{ scope_type: 'COMPANY', scope_id: companyId, effect: 'ALLOW' }],
  session: {
    id: '7d000000-0000-4000-8000-000000000007',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: companyId, branch_id: null, warehouse_id: null, counter_id: null },
  },
};
const plan = {
  sales_order: {
    id: orderId,
    document_no: 'SO/PST/202611/0007',
    invoice_no: 'INV/PST/202611/0007',
    customer_id: orderId,
    customer_name: 'Proyek Ruko',
  },
  lines: [
    {
      sales_order_item_id: lineId,
      line_no: 1,
      sku: 'SMN-50',
      name: 'Semen PC 50 kg',
      unit: 'Sak',
      sold_qty_base: '100.0000',
      planned_qty_base: '0.0000',
      remaining_qty_base: '100.0000',
    },
  ],
  addresses: [
    {
      id: addressId,
      label: 'Lokasi proyek',
      address_type: 'DELIVERY',
      address_line: 'Jl. Raya Nogosari 12',
      city: 'Boyolali',
      is_default: true,
    },
  ],
  recipient: { name: 'Pak Mandor', phone: '0812 3456 7890' },
  delivery_orders: [],
  fully_planned: false,
};
const document = (status: 'WAITING' | 'CANCELLED') => ({
  id: deliveryId,
  document_no: 'SJ/PST/202611/0001',
  status,
  version_no: status === 'WAITING' ? 1 : 2,
  warehouse_name: 'Gudang Utama',
  scheduled_date: '2026-11-27',
  notes: null,
  sales_order_id: orderId,
  sales_document_no: 'SO/PST/202611/0007',
  invoice_no: 'INV/PST/202611/0007',
  customer_name: 'Proyek Ruko',
  recipient_name: 'Pak Mandor',
  recipient_phone: '0812 3456 7890',
  address_text: 'Jl. Raya Nogosari 12, Boyolali',
  created_at: '2026-11-26T03:00:00.000Z',
  created_by: 'gudang',
  cancelled_at: status === 'CANCELLED' ? '2026-11-26T04:00:00.000Z' : null,
  cancel_reason: status === 'CANCELLED' ? 'Pelanggan minta ganti jadwal' : null,
  cancel_note: null,
  items: [
    {
      line_no: 1,
      sku: 'SMN-50',
      name: 'Semen PC 50 kg',
      unit: 'Sak',
      planned_qty_base: '40.0000',
      dispatched_qty_base: '0.0000',
      delivered_qty_base: '0.0000',
    },
  ],
  cancel_reasons:
    status === 'WAITING'
      ? [{ id: reasonId, name: 'Pelanggan minta ganti jadwal', requires_note: false }]
      : [],
});
const detail = (status: 'WAITING' | 'CANCELLED') => ({
  id: deliveryId,
  document_no: 'SJ/PST/202611/0001',
  version_no: status === 'WAITING' ? 1 : 2,
  status,
  branch_id: companyId,
  source_warehouse_id: companyId,
  warehouse_code: 'GU',
  warehouse_name: 'Gudang Utama',
  sales_order_id: orderId,
  scheduled_date: '2026-11-27',
  items: [],
  assignments: [],
  attempts: [],
});

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Username').fill('gudang');
  await page.getByLabel('Kata sandi').fill('valid-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(/\/select-context$/);
  await page.context().addCookies([
    {
      name: '__Host-tbpsr_csrf',
      value: 'synthetic-delivery-csrf',
      domain: '127.0.0.1',
      path: '/',
      secure: true,
      sameSite: 'Strict',
    },
  ]);
}

test('DLV-02b gudang membuat surat jalan sebagian lalu membatalkannya', async ({ page }, info) => {
  let status: 'WAITING' | 'CANCELLED' = 'WAITING';
  const created: Record<string, unknown>[] = [];
  const cancelled: Record<string, unknown>[] = [];
  const keys: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'delivery-token', expires_at: '2026-11-27T00:00:00Z' }),
      );
    if (path === '/api/v1/me') return json(route, envelope(profile));
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/sales-orders/${orderId}/delivery-plan`) {
      expect(request.headers()['x-company-id']).toBe(companyId);
      return json(route, envelope(plan));
    }
    if (path === '/api/v1/delivery-orders' && request.method() === 'POST') {
      keys.push(request.headers()['idempotency-key'] ?? '');
      created.push(request.postDataJSON() as Record<string, unknown>);
      return json(route, envelope({ id: deliveryId, document_no: 'SJ/PST/202611/0001' }), 201);
    }
    if (path === `/api/v1/delivery-orders/${deliveryId}/document`)
      return json(route, envelope(document(status)));
    if (path === `/api/v1/delivery-orders/${deliveryId}/cancel` && request.method() === 'POST') {
      keys.push(request.headers()['idempotency-key'] ?? '');
      cancelled.push(request.postDataJSON() as Record<string, unknown>);
      status = 'CANCELLED';
      return json(route, envelope({ id: deliveryId, status, version_no: 2 }));
    }
    if (path === `/api/v1/delivery-orders/${deliveryId}`)
      return json(route, envelope(detail(status)));
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto(`/delivery/new?order=${orderId}`);
  await expect(page.getByRole('heading', { name: 'Buat surat jalan' })).toBeVisible();
  await expect(page.getByText('INV/PST/202611/0007')).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel('Kirim kali ini Semen PC 50 kg').fill('40');
  await page.getByLabel('Tanggal kirim').fill(tomorrow);
  await page.getByRole('button', { name: 'Buat surat jalan', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/delivery/${deliveryId}$`));
  expect(created).toEqual([
    expect.objectContaining({
      sales_order_id: orderId,
      delivery_address_id: addressId,
      scheduled_date: tomorrow,
      recipient_name: 'Pak Mandor',
      items: [{ sales_order_item_id: lineId, qty: '40' }],
    }),
  ]);
  const panel = page.getByRole('region', { name: 'Surat jalan' });
  await expect(panel.getByText('Jl. Raya Nogosari 12, Boyolali')).toBeVisible();
  await expect(panel.getByText('40 Sak')).toBeVisible();
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  if (info.project.name === 'desktop')
    await page.screenshot({ path: info.outputPath('delivery-order.png'), fullPage: true });

  await panel.getByRole('button', { name: 'Batalkan surat jalan' }).click();
  await panel.getByRole('combobox', { name: /^Alasan/ }).selectOption(reasonId);
  await panel.getByRole('button', { name: 'Ya, batalkan' }).click();
  await expect(panel.getByText(/Pelanggan minta ganti jadwal/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Batalkan surat jalan' })).toHaveCount(0);
  expect(cancelled).toEqual([{ expected_version: 1, reason_code_id: reasonId }]);
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);
  expect(keys.every((k) => k.length > 0)).toBe(true);
});

test('DLV-02c gudang mencetak surat jalan A5; cetakan tercatat', async ({ page }, info) => {
  const keys: string[] = [];
  const doc = document('WAITING');
  const printed = (copy: number) => ({
    print_id: `7d000000-0000-4000-8000-00000000010${copy}`,
    copy_no: copy,
    reprint: copy > 1,
    layout: 'A5',
    printed_at: '2026-11-26T05:00:00.000Z',
    printed_by: 'gudang',
    store: {
      company_name: 'Putra SR',
      branch_name: 'Pusat',
      address_lines: ['Jl. Solo-Purwodadi Km 12', 'Nogosari, Boyolali'],
      phone: '0271 000000',
    },
    delivery: {
      id: deliveryId,
      document_no: doc.document_no,
      status: 'WAITING',
      scheduled_date: doc.scheduled_date,
      warehouse_name: doc.warehouse_name,
      notes: 'Bongkar di gudang belakang',
      sales_document_no: doc.sales_document_no,
      invoice_no: doc.invoice_no,
      customer_name: doc.customer_name,
      recipient_name: doc.recipient_name,
      recipient_phone: doc.recipient_phone,
      address_text: doc.address_text,
      created_by: 'gudang',
    },
    items: [{ line_no: 1, sku: 'SMN-50', name: 'Semen PC 50 kg', unit: 'Sak', qty: '40' }],
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'delivery-token', expires_at: '2026-11-27T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({ ...profile, permissions: [...profile.permissions, 'delivery.order.print'] }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/delivery-orders/${deliveryId}/document`)
      return json(route, envelope(doc));
    if (path === `/api/v1/delivery-orders/${deliveryId}`)
      return json(route, envelope(detail('WAITING')));
    if (path === `/api/v1/delivery-orders/${deliveryId}/prints` && request.method() === 'POST') {
      keys.push(request.headers()['idempotency-key'] ?? '');
      expect(request.postDataJSON()).toMatchObject({ layout: 'A5' });
      return json(route, envelope(printed(keys.length)), 201);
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
  await page.goto(`/delivery/${deliveryId}`);
  await page.getByRole('link', { name: 'Cetak surat jalan', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/delivery/${deliveryId}/print$`));
  await expect(page.getByRole('heading', { name: 'Cetak surat jalan' })).toBeVisible();
  expect(keys).toHaveLength(0);

  await page.getByRole('button', { name: 'Cetak surat jalan', exact: true }).click();
  const paper = page.getByTestId('delivery-note-a5');
  await expect(paper.getByText('ASLI')).toBeVisible();
  await expect(paper.getByText('SJ/PST/202611/0001')).toBeVisible();
  await expect(paper.getByText('Jl. Raya Nogosari 12, Boyolali')).toBeVisible();
  await expect(paper.getByRole('cell', { name: '40' })).toBeVisible();
  await expect(paper.getByText('Bongkar di gudang belakang')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed?: number }).printed))
    .toBe(1);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByLabel('Alasan cetak ulang (boleh kosong)').fill('kertas sobek');
  await page.getByRole('button', { name: 'Cetak surat jalan', exact: true }).click();
  await expect(paper.getByText('SALINAN KE-2')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(2);

  // Print preview: only the A5 sheet is visible.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'Cetak surat jalan' })).toBeHidden();
  await expect(paper).toBeVisible();
  if (info.project.name === 'desktop')
    await paper.screenshot({ path: info.outputPath('delivery-note-a5.png') });
});

test('DLV-05/06/07 gudang menugaskan sopir, menandai siap, lalu memberangkatkan', async ({
  page,
}) => {
  const driver = '7d000000-0000-4000-8000-000000000201';
  let current = {
    ...document('WAITING'),
    assignment: null as null | {
      driver_employee_id: string;
      driver_name: string;
      vehicle_reference: string | null;
    },
    dispatched_at: null as string | null,
    drivers: [{ id: driver, name: 'Pak Sopir' }],
  };
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'delivery-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({
          ...profile,
          permissions: [
            ...profile.permissions,
            'delivery.assign',
            'delivery.prepare',
            'delivery.dispatch',
          ],
        }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/delivery-orders/${deliveryId}/document`)
      return json(route, envelope(current));
    if (path === `/api/v1/delivery-orders/${deliveryId}`)
      return json(route, envelope(detail('WAITING')));
    const step = /\/(assign|ready|dispatch)$/u.exec(path)?.[1];
    if (step && request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      calls.push({ action: step, body });
      if (step === 'assign')
        current = {
          ...current,
          assignment: {
            driver_employee_id: driver,
            driver_name: 'Pak Sopir',
            vehicle_reference: (body.vehicle_reference as string | null) ?? null,
          },
        };
      if (step === 'ready') current = { ...current, status: 'READY', version_no: 2 };
      if (step === 'dispatch')
        current = {
          ...current,
          status: 'OUT_FOR_DELIVERY',
          version_no: 3,
          drivers: [],
          dispatched_at: '2026-11-30T03:00:00.000Z',
        };
      return json(route, envelope({ id: deliveryId, status: current.status }));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto(`/delivery/${deliveryId}`);
  const steps = page.getByRole('region', { name: 'Langkah pengiriman' });
  await expect(steps.getByText('Belum ada sopir.')).toBeVisible();
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await steps.getByLabel('Pilih sopir').selectOption(driver);
  await steps.getByLabel('Nomor kendaraan (boleh kosong)').fill('AD 1234 XY');
  await steps.getByRole('button', { name: 'Tugaskan sopir' }).click();
  await expect(steps.getByRole('definition').filter({ hasText: 'Pak Sopir' })).toBeVisible();
  await steps.getByRole('button', { name: 'Tandai siap dimuat' }).click();
  await expect(steps.getByRole('button', { name: 'Berangkatkan' })).toBeEnabled();
  await steps.getByRole('button', { name: 'Berangkatkan' }).click();
  await expect(steps.getByText(/^Berangkat /u)).toBeVisible();
  await expect(steps.getByRole('button')).toHaveCount(0);
  expect(calls.map((c) => c.action)).toEqual(['assign', 'ready', 'dispatch']);
  expect(calls[0]!.body).toMatchObject({
    driver_employee_id: driver,
    vehicle_reference: 'AD 1234 XY',
  });
  expect(calls[2]!.body).toEqual({ expected_version: 2 });
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('DLV-09 bukti terima: foto dari kamera dikecilkan, diunggah, lalu surat jalan selesai', async ({
  page,
}) => {
  const lineId = '7d000000-0000-4000-8000-000000000301';
  const attachment = '7d000000-0000-4000-8000-000000000302';
  // A real 1x1 PNG, so the browser's canvas really decodes and re-encodes it.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const base = document('WAITING');
  let current: Record<string, unknown> = {
    ...base,
    status: 'OUT_FOR_DELIVERY',
    version_no: 3,
    items: [{ ...base.items[0], id: lineId, dispatched_qty_base: '40.0000' }],
    assignment: {
      driver_employee_id: '7d000000-0000-4000-8000-000000000201',
      driver_name: 'Pak Sopir',
      vehicle_reference: null,
    },
    dispatched_at: '2026-11-30T03:00:00.000Z',
    drivers: [],
    proof_of_delivery: null,
  };
  const uploads: { type: string | undefined; size: number; first: number[] }[] = [];
  let completed: Record<string, unknown> | null = null;
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'delivery-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({ ...profile, permissions: [...profile.permissions, 'delivery.complete'] }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/delivery-orders/${deliveryId}/document`)
      return json(route, envelope(current));
    if (path === `/api/v1/delivery-orders/${deliveryId}`)
      return json(route, envelope(detail('WAITING')));
    if (path === `/api/v1/delivery-orders/${deliveryId}/pod-photo`) {
      if (request.method() === 'POST') {
        const body = request.postDataBuffer() ?? Buffer.alloc(0);
        uploads.push({
          type: request.headers()['content-type'],
          size: body.length,
          first: [...body.subarray(0, 3)],
        });
        return json(
          route,
          envelope({ attachment_id: attachment, mime_type: 'image/jpeg', byte_size: body.length }),
          201,
        );
      }
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    }
    if (path === `/api/v1/delivery-orders/${deliveryId}/complete`) {
      completed = request.postDataJSON() as Record<string, unknown>;
      current = {
        ...current,
        status: 'DELIVERED',
        version_no: 4,
        proof_of_delivery: {
          recipient_name: 'Bu Ani',
          received_at: '2026-11-30T05:00:00.000Z',
          notes: null,
          result_status: 'DELIVERED',
        },
      };
      return json(route, envelope({ id: deliveryId, status: 'DELIVERED' }));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto(`/delivery/${deliveryId}`);
  const form = page.getByRole('form', { name: 'Bukti terima' });
  await expect(form.getByLabel('Nama penerima')).toHaveValue('Pak Mandor');
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await form.getByLabel('Nama penerima').fill('Bu Ani');
  await form
    .getByLabel('Foto barang diterima')
    .setInputFiles({ name: 'pod.png', mimeType: 'image/png', buffer: png });
  await form.getByRole('button', { name: 'Simpan bukti terima' }).click();
  const view = page.getByRole('region', { name: 'Bukti terima' });
  await expect(view.getByText('Semua barang diterima.')).toBeVisible();
  await expect(view.getByRole('img', { name: 'Foto bukti terima' })).toBeVisible();
  // The browser re-encoded the photo as JPEG (FF D8 FF) before sending raw bytes.
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatchObject({ type: 'application/octet-stream', first: [0xff, 0xd8, 0xff] });
  expect(uploads[0]!.size).toBeLessThanOrEqual(524288);
  expect(completed).toEqual({
    expected_version: 3,
    recipient_name: 'Bu Ani',
    photo_attachment_id: attachment,
    items: [{ delivery_order_item_id: lineId, delivered_qty: '40' }],
  });
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('DLV-08/10/11 kirim gagal dengan alasan, barang diterima kembali di gudang, lalu ditutup', async ({
  page,
}) => {
  const lineId = '7d000000-0000-4000-8000-000000000401';
  const failReason = '7d000000-0000-4000-8000-000000000402';
  const base = document('WAITING');
  let current: Record<string, unknown> = {
    ...base,
    status: 'OUT_FOR_DELIVERY',
    version_no: 3,
    items: [
      {
        ...base.items[0],
        id: lineId,
        dispatched_qty_base: '40.0000',
        returned_qty_base: '0.0000',
      },
    ],
    cancel_reasons: [],
    assignment: {
      driver_employee_id: '7d000000-0000-4000-8000-000000000201',
      driver_name: 'Pak Sopir',
      vehicle_reference: null,
    },
    dispatched_at: '2026-11-30T03:00:00.000Z',
    drivers: [],
    proof_of_delivery: null,
    failure: null,
    returned_at: null,
    closed_at: null,
    fail_reasons: [{ id: failReason, name: 'Penerima tidak ada di lokasi', requires_note: false }],
  };
  const calls: { action: string; body: unknown }[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/auth/login' || path === '/api/v1/auth/refresh')
      return json(
        route,
        envelope({ access_token: 'delivery-token', expires_at: '2026-12-31T00:00:00Z' }),
      );
    if (path === '/api/v1/me')
      return json(
        route,
        envelope({
          ...profile,
          permissions: [
            ...profile.permissions,
            'delivery.attempt.create',
            'delivery.return',
            'delivery.close',
          ],
        }),
      );
    if (path === '/api/v1/me/contexts')
      return json(
        route,
        envelope({ companies: [], branches: [], warehouses: [], counters: [], combinations: [] }),
      );
    if (path === `/api/v1/delivery-orders/${deliveryId}/document`)
      return json(route, envelope(current));
    if (path === `/api/v1/delivery-orders/${deliveryId}`)
      return json(route, envelope(detail('WAITING')));
    const action = path.split('/').pop()!;
    if (['attempts', 'return-to-warehouse', 'close'].includes(action)) {
      calls.push({ action, body: request.postDataJSON() });
      const v = (current.version_no as number) + 1;
      if (action === 'attempts')
        current = {
          ...current,
          status: 'FAILED',
          version_no: v,
          fail_reasons: [],
          failure: {
            reason: 'Penerima tidak ada di lokasi',
            note: null,
            failed_at: '2026-11-30T05:00:00.000Z',
          },
        };
      else if (action === 'return-to-warehouse')
        current = {
          ...current,
          status: 'RETURNED',
          version_no: v,
          returned_at: '2026-11-30T07:00:00.000Z',
        };
      else
        current = {
          ...current,
          status: 'CLOSED',
          version_no: v,
          closed_at: '2026-11-30T08:00:00.000Z',
        };
      return json(route, envelope({ id: deliveryId, status: current.status, version_no: v }));
    }
    return json(route, { error: { code: 'NOT_MOCKED', message: path } }, 500);
  });
  await signIn(page);
  await page.goto(`/delivery/${deliveryId}`);
  const section = page.getByRole('region', { name: 'Kirim gagal, barang kembali, tutup' });
  await section.getByRole('button', { name: 'Catat kirim gagal' }).click();
  const form = section.getByRole('form', { name: 'Catat kirim gagal' });
  await form.getByLabel('Alasan').selectOption(failReason);
  let results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
  await form.getByRole('button', { name: 'Simpan kirim gagal' }).click();
  await expect(section.getByText(/Penerima tidak ada di lokasi/u)).toBeVisible();
  await expect(section.getByText('Semen PC 50 kg: 40 Sak')).toBeVisible();
  await section.getByRole('button', { name: 'Terima kembali di gudang' }).click();
  await expect(section.getByText(/sudah kembali ke gudang/u)).toBeVisible();
  await section.getByRole('button', { name: 'Tutup surat jalan' }).click();
  await expect(section.getByText(/Surat jalan ditutup/u)).toBeVisible();
  await expect(section.getByRole('button')).toHaveCount(0);
  expect(calls).toEqual([
    {
      action: 'attempts',
      body: { expected_version: 3, outcome: 'FAILED', reason_code_id: failReason },
    },
    { action: 'return-to-warehouse', body: { expected_version: 4 } },
    { action: 'close', body: { expected_version: 5 } },
  ]);
  results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
