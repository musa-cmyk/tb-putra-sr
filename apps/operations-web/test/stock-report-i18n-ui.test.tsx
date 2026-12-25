// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ReportsPage from '../app/reports/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-stock-report-token',
  profile: {
    user: { id: '7b000000-0000-4000-8000-000000000001' },
    session: {
      id: '7b000000-0000-4000-8000-000000000002',
      context: { company_id: '7b000000-0000-4000-8000-000000000003' },
    },
    permissions: ['report.read', 'report.generate', 'inventory.balance.read', 'attachment.read'],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/inventory/stock-lookup-api', async (original) => ({
  ...(await original<object>()),
  readWarehouses: () =>
    Promise.resolve([
      { id: '7b000000-0000-4000-8000-000000000012', code: 'GDG', name: 'Gudang Utama' },
    ]),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
const allPermissions = [...session.profile.permissions];
const requestId = '7b000000-0000-4000-8000-000000000099';
const jobId = '7b000000-0000-4000-8000-000000000010';
const attachmentId = '7b000000-0000-4000-8000-000000000011';
const warehouseId = '7b000000-0000-4000-8000-000000000012';
const stockReport = {
  id: jobId,
  status: 'COMPLETED',
  output_available: true,
  output_attachment_id: attachmentId,
  row_count: '1',
  as_of_at: '2026-10-14T03:04:05.123Z',
  generated_at: '2026-10-14T03:04:07.456Z',
  freshness_status: 'SNAPSHOT',
};
const catalog = [{ code: 'INVENTORY_STOCK_QUANTITY_V1', name: 'Nama definisi server' }];
function response(data: unknown) {
  return new Response(JSON.stringify({ data, meta: { request_id: requestId } }), {
    headers: { 'content-type': 'application/json' },
  });
}
function failure(code: string, message: string, status: number) {
  return new Response(
    JSON.stringify({ error: { code, message }, meta: { request_id: requestId } }),
    {
      status,
      headers: { 'content-type': 'application/json' },
    },
  );
}
function mockRoutes(job = stockReport) {
  return vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith('/reports/catalog')) return response(catalog);
    if (path.endsWith('/report-jobs') && init?.method === 'POST') return response({ id: jobId });
    if (path.endsWith(`/report-jobs/${jobId}`)) return response(job);
    throw new Error('Unexpected synthetic route');
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  localStorage.clear();
  session.profile.permissions = [
    'report.read',
    'report.generate',
    'inventory.balance.read',
    'attachment.read',
  ];
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  binding = bindAuthenticatedApiSession(session);
  vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=synthetic-report-csrf');
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          data: [{ code: 'INVENTORY_STOCK_QUANTITY_V1', name: 'Nama definisi server' }],
          meta: { request_id: '7b000000-0000-4000-8000-000000000099' },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  binding.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <ReportsPage />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
async function language(locale: 'id-ID' | 'en-US') {
  await userEvent
    .setup()
    .selectOptions(screen.getByRole('combobox', { name: /^(Bahasa|Language)$/ }), locale);
}
async function generate() {
  const button = await screen.findByRole('button', {
    name: /^(Buat CSV stok|Generate stock CSV)$/,
  });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.setup().click(button);
}
describe('PRD-ADM-008 / AC-GEN-035 stock report localization', () => {
  it('repro: switches the existing stock report controls to English', async () => {
    const user = userEvent.setup();
    mount();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByRole('heading', { name: 'Stock reports' })).toBeVisible();
    expect(screen.getByLabelText('Search SKU or product')).toBeVisible();
  });

  it('keeps filters, completed job, timestamps and CSV bytes across locale changes', async () => {
    const routes = mockRoutes();
    const csv =
      'record_type,on_hand,reserved,available\r\nDATA,999999999999999.1234,0.1000,999999999999999.0234\r\n';
    const baseRoutes = routes.getMockImplementation()!;
    routes.mockImplementation(async (input, init) => {
      if (String(input).endsWith(`/attachments/${attachmentId}/download`))
        return response({ download_url: `/api/v1/attachments/${attachmentId}/content` });
      if (String(input).endsWith(`/attachments/${attachmentId}/content`))
        return new Response(csv, { headers: { 'content-type': 'text/csv' } });
      return baseRoutes(input, init);
    });
    let downloaded: Blob | undefined;
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(blob: Blob) {
          downloaded = blob;
          return 'blob:synthetic-stock';
        }
        static override revokeObjectURL = vi.fn();
      },
    );
    let clickedAnchor: HTMLAnchorElement | undefined;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- capture the clicked anchor
      clickedAnchor = this;
    });
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText('Cari SKU atau produk'), '  SKU pengguna  ');
    await screen.findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(screen.getByLabelText('Gudang'), 'Gudang Utama');
    await user.click(screen.getByLabelText('Sertakan saldo nol yang ada'));
    await user.click(screen.getByLabelText('Hanya anomali stok negatif'));
    await generate();
    await screen.findByText('Siap diunduh');
    const requestsBefore = routes.mock.calls.length;
    await language('en-US');
    expect(screen.getByLabelText('Search SKU or product')).toHaveValue('  SKU pengguna  ');
    expect(screen.getByLabelText('Warehouse')).toHaveValue(warehouseId);
    expect(screen.getByLabelText('Include existing zero balances')).toBeChecked();
    expect(screen.getByLabelText('Negative stock anomalies only')).toBeChecked();
    expect(screen.getByRole('region', { name: 'Report result' })).toBeVisible();
    expect(screen.getByText(`Data as of: ${stockReport.as_of_at}`)).toBeVisible();
    expect(screen.getByText(`Generated: ${stockReport.generated_at}`)).toBeVisible();
    expect(screen.getByText('1 stock row')).toBeVisible();
    expect(routes).toHaveBeenCalledTimes(requestsBefore);
    await user.click(screen.getByRole('button', { name: 'Download stock CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const anchor = clickedAnchor!;
    expect(anchor.download).toBe('kuantitas-stok-demo.csv');
    expect(anchor.href).toBe('blob:synthetic-stock');
    expect(Array.from(new Uint8Array(await downloaded!.arrayBuffer()))).toEqual(
      Array.from(new TextEncoder().encode(csv)),
    );
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-stock');
    const post = routes.mock.calls.find(
      ([input, init]) => String(input).endsWith('/report-jobs') && init?.method === 'POST',
    )!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({
      report_code: 'INVENTORY_STOCK_QUANTITY_V1',
      format: 'CSV',
      parameters_json: {
        definition_version: 1,
        q: 'SKU pengguna',
        warehouse_id: warehouseId,
        include_zero: true,
        anomaly_only: true,
      },
    });
    expect(new Headers(post[1]?.headers).get('X-CSRF-Token')).toBe('synthetic-report-csrf');
    expect(new Headers(post[1]?.headers).get('X-Company-Id')).toBe(
      session.profile.session.context.company_id,
    );
    await language('id-ID');
    expect(screen.getByText('Siap diunduh')).toBeVisible();
    expect(screen.getByLabelText('Cari SKU atau produk')).toHaveValue('  SKU pengguna  ');
  });

  it('localizes loading and unavailable catalog states without changing the request', async () => {
    const pending = deferred<Response>();
    vi.mocked(fetch).mockReturnValue(pending.promise);
    mount();
    expect(screen.getByText('Memuat jenis laporan.')).toBeVisible();
    await language('en-US');
    expect(screen.getByText('Loading report types.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Generate stock CSV' })).toBeDisabled();
    await act(async () => {
      pending.resolve(response([]));
    });
    expect(await screen.findByText('Stock reports are not available in this scope.')).toBeVisible();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('recovers from a catalog failure in the current language', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(failure('INTERNAL_ERROR', 'private synthetic detail', 500))
      .mockResolvedValueOnce(response(catalog));
    mount();
    await screen.findByText('Laporan tidak dapat dimuat.');
    await language('en-US');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Generate stock CSV' })).toBeEnabled(),
    );
    expect(screen.queryByText('private synthetic detail')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['QUEUED', 'Dalam antrean', 'Queued'],
    ['RUNNING', 'Sedang dibuat', 'Generating'],
    ['COMPLETED', 'Siap diunduh', 'Ready to download'],
    ['FAILED', 'Gagal — hasil belum tersedia', 'Failed — no result is available'],
    ['OTHER', 'Status belum dikenali', 'Status is not recognized'],
  ])('renders %s from the unchanged canonical status in either locale', async (status, id, en) => {
    mockRoutes({ ...stockReport, status, row_count: '0', output_available: false });
    mount();
    await generate();
    await screen.findByText(id);
    expect(screen.getByText('Tidak ada baris stok pada filter ini.')).toBeVisible();
    await language('en-US');
    expect(screen.getByText(en)).toBeVisible();
    expect(screen.getByText('No stock rows match these filters.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Download stock CSV' })).toBeDisabled();
  });

  it('keeps the job identity while loading, failing and explicitly retrying its read', async () => {
    const pending = deferred<Response>();
    const routes = mockRoutes();
    const base = routes.getMockImplementation()!;
    let reads = 0;
    routes.mockImplementation(async (input, init) =>
      String(input).endsWith(`/report-jobs/${jobId}`)
        ? ++reads === 1
          ? pending.promise
          : response(stockReport)
        : base(input, init),
    );
    mount();
    await generate();
    await screen.findByText('Memuat hasil.');
    await language('en-US');
    expect(screen.getByText('Loading result.')).toBeVisible();
    await act(async () => {
      pending.resolve(failure('FORBIDDEN', 'private scope detail', 403));
    });
    await screen.findByText('The result is unavailable or permissions have changed.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText('Ready to download');
    expect(reads).toBe(2);
    expect(routes.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(screen.queryByText('private scope detail')).not.toBeInTheDocument();
  });

  it.each([
    [
      'STATE_CONFLICT',
      'Hasil melebihi 100 DATA; persempit filter',
      409,
      'Results exceed 100 DATA rows; narrow the filters',
    ],
    ['STATE_CONFLICT', 'CSV melampaui batas 1 MiB', 409, 'CSV exceeds the 1 MiB limit'],
    ['VALIDATION_FAILED', 'private synthetic detail', 422, 'Review the report filters.'],
    [
      'FORBIDDEN',
      'private synthetic detail',
      403,
      'This action is not permitted for this report or scope.',
    ],
    [
      'STATE_CONFLICT',
      'private synthetic detail',
      409,
      'Report data or state changed. Reload and review.',
    ],
    ['INTERNAL_ERROR', 'private synthetic detail', 500, 'The action did not succeed. Try again.'],
  ])(
    'localizes safe %s/%s feedback while retaining code, status and request ID',
    async (code, message, status, en) => {
      const routes = mockRoutes();
      const base = routes.getMockImplementation()!;
      routes.mockImplementation(async (input, init) =>
        init?.method === 'POST' ? failure(code, message, status) : base(input, init),
      );
      mount();
      await generate();
      await waitFor(() => expect(screen.getByText(new RegExp(requestId))).toBeVisible());
      const count = routes.mock.calls.length;
      await language('en-US');
      expect(
        screen.getByText(`${en} [${code}] HTTP ${status} request_id=${requestId}`),
      ).toBeVisible();
      expect(screen.queryByText(/private synthetic detail/)).not.toBeInTheDocument();
      expect(routes).toHaveBeenCalledTimes(count);
    },
  );

  it('retains the original payload and idempotency intent after an uncertain network result and locale switch', async () => {
    const routes = mockRoutes();
    const base = routes.getMockImplementation()!;
    let posts = 0;
    routes.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && ++posts === 1)
        throw new TypeError('private synthetic network detail');
      return base(input, init);
    });
    mount();
    await generate();
    await screen.findByText('Tindakan belum berhasil. Coba lagi.');
    await language('en-US');
    expect(screen.getByText('The action did not succeed. Try again.')).toBeVisible();
    expect(posts).toBe(1);
    await generate();
    await screen.findByText('Ready to download');
    const calls = routes.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]?.body).toBe(calls[1]![1]?.body);
    const key = new Headers(calls[0]![1]?.headers).get('Idempotency-Key');
    expect(key).toBeTruthy();
    expect(new Headers(calls[1]![1]?.headers).get('Idempotency-Key')).toBe(key);
  });

  it.each(['report.generate', 'inventory.balance.read'])(
    'retains the %s guard in either locale, including synthetic form submission',
    async (permission) => {
      session.profile.permissions = allPermissions.filter((p) => p !== permission);
      mockRoutes();
      mount();
      await language('en-US');
      const button = screen.getByRole('button', { name: 'Generate stock CSV' });
      expect(button).toBeDisabled();
      fireEvent.submit(button.closest('form')!);
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    },
  );

  it('keeps attachment authorization separate from report generation', async () => {
    session.profile.permissions = allPermissions.filter((p) => p !== 'attachment.read');
    const routes = mockRoutes();
    mount();
    await generate();
    await screen.findByText('Siap diunduh');
    await language('en-US');
    expect(screen.getByRole('button', { name: 'Download stock CSV' })).toBeDisabled();
    expect(routes.mock.calls.some(([input]) => String(input).includes('/attachments/'))).toBe(
      false,
    );
  });

  it('does not fetch report metadata without report.read', async () => {
    session.profile.permissions = allPermissions.filter((p) => p !== 'report.read');
    mount();
    expect(screen.queryByRole('heading', { name: 'Laporan stok' })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
