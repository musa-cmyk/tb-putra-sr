// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createHash, webcrypto } from 'node:crypto';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from '../app/admin/migration/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-migration-token',
  profile: {
    user: { id: '7c000000-0000-4000-8000-000000000001' },
    session: {
      id: '7c000000-0000-4000-8000-000000000002',
      context: { company_id: '7c000000-0000-4000-8000-000000000003' },
    },
    permissions: [
      'migration.read',
      'migration.manage',
      'migration.validate',
      'migration.commit',
      'reconciliation.run',
      'attachment.create',
      'report.generate',
    ],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
const allPermissions = [...session.profile.permissions];
const requestId = '7c000000-0000-4000-8000-000000000099';
const batchId = '7c000000-0000-4000-8000-000000000010';
const fileId = '7c000000-0000-4000-8000-000000000011';
const jobId = '7c000000-0000-4000-8000-000000000012';
const attachmentId = '7c000000-0000-4000-8000-000000000013';
const approvalId = '7c000000-0000-4000-8000-000000000014';
function preview(status = 'DRAFT') {
  return {
    id: batchId,
    status,
    version_no: 7,
    created_by: session.profile.user.id,
    file_id: fileId,
    approval_request_id: approvalId,
    summary: {} as Record<string, unknown>,
    rows: [
      {
        row_ref: '/products/0',
        entity_type: 'product',
        source_record_id: 'DEMO:Product-User',
        normalized: { code: 'DEMO-P1', name: 'Nama produk pengguna' },
        validation_status: 'VALID',
        issues: [],
        target_id: null,
      },
      {
        row_ref: '/skus/0',
        entity_type: 'sku',
        source_record_id: 'DEMO:SKU-User',
        normalized: { sku: 'DEMO-S1' },
        validation_status: 'ERROR',
        issues: ['MIG_REF_MISSING'],
        target_id: null,
      },
    ],
  };
}
function response(data: unknown) {
  return new Response(JSON.stringify({ data, meta: { request_id: requestId } }), {
    headers: { 'content-type': 'application/json' },
  });
}
function failure(code: string, status: number) {
  return new Response(
    JSON.stringify({
      error: { code, message: 'private synthetic detail' },
      meta: { request_id: requestId },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mockRoutes(view = preview()) {
  return vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if (init?.method === 'POST') {
      if (path.endsWith('/report-jobs'))
        return response({ id: jobId, status: 'QUEUED', output_attachment_id: null });
      if (path.endsWith('/files'))
        return response({ id: fileId, upload_url: `/api/v1/attachments/${fileId}/upload` });
      return response(view);
    }
    if (init?.method === 'PUT') return response({});
    if (path.endsWith('/migration-batches')) return response([view]);
    if (path.endsWith(`/migration-batches/${batchId}/preview`)) return response(view);
    if (path.endsWith(`/report-jobs/${jobId}`))
      return response({ id: jobId, status: 'FAILED', output_attachment_id: null });
    throw new Error('Unexpected synthetic route');
  });
}
beforeEach(() => {
  localStorage.clear();
  session.profile.permissions = [...allPermissions];
  vi.stubGlobal('crypto', webcrypto);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  binding = bindAuthenticatedApiSession(session);
  vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=synthetic-migration-csrf');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response([]));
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
        <Page />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
async function language(locale: 'id-ID' | 'en-US') {
  await userEvent
    .setup()
    .selectOptions(screen.getByRole('combobox', { name: /^(Bahasa|Language)$/ }), locale);
}
async function selectBatch() {
  const select = screen.getByLabelText(/^(Batch impor|Import batch)$/);
  await screen.findByRole('option', { name: /^7c000000 -/ });
  await userEvent.setup().selectOptions(select, batchId);
  await screen.findByRole('region', { name: /^(Detail batch|Batch details)$/ });
}
describe('PRD-ADM-008 / AC-GEN-035 migration demo localization', () => {
  it('repro: translates the migration demo heading and controls after switching to English', async () => {
    mount();
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByRole('heading', { name: 'Product/SKU demo import' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Create demo batch' })).toBeVisible();
  });

  it('preserves the selected File, batch, preview, issue codes and upload bytes across a locale change', async () => {
    const view = preview('FAILED');
    view.summary = { reconciliation: { source_count: 2, matched_count: 1, outcome: 'DIFFERENCE' } };
    const routes = mockRoutes(view);
    mount();
    await selectBatch();
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        schema_version: 1,
        source_system: 'DEMO',
        source_version: '1',
        products: [
          {
            source_record_id: 'DEMO:Product-User',
            code: 'DEMO-P1',
            name: 'Nama produk pengguna',
            category_id: '7c000000-0000-4000-8000-000000000020',
          },
        ],
        skus: [],
      }),
    );
    const file = new File([bytes], 'demo-pilihan.json', { type: 'application/json' });
    const read = vi.fn(async () => bytes.buffer);
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    await userEvent.setup().upload(screen.getByLabelText('File JSON sintetis'), file);
    const calls = routes.mock.calls.length;
    await language('en-US');
    expect(screen.getByLabelText('Import batch')).toHaveValue(batchId);
    expect(screen.getByLabelText<HTMLInputElement>('Synthetic JSON file').files?.[0]).toBe(file);
    expect(screen.getByRole('button', { name: 'Upload and scan' })).toBeEnabled();
    expect(screen.getByRole('region', { name: 'Row validation results' })).toHaveAttribute(
      'tabindex',
      '0',
    );
    expect(screen.getByRole('table', { name: 'Validation preview' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'DEMO-P1 Nama produk pengguna' })).toBeVisible();
    expect(screen.getByText('DEMO:Product-User')).toBeVisible();
    expect(screen.getByText('MIG_REF_MISSING')).toBeVisible();
    expect(screen.getByRole('cell', { name: 'Needs correction' })).toBeVisible();
    expect(screen.getByText(JSON.stringify(view.summary.reconciliation))).toBeVisible();
    expect(screen.getByText(`Version 7 · Batch ${batchId}`)).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Open the approval queue to review the request' }),
    ).toHaveAttribute('href', `/approvals/${approvalId}`);
    expect(routes).toHaveBeenCalledTimes(calls);
    expect(read).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Upload and scan' }));
    await waitFor(() =>
      expect(
        routes.mock.calls.some(([input]) => String(input).endsWith('/attachments/complete')),
      ).toBe(true),
    );
    expect(read).toHaveBeenCalledOnce();
    const intent = routes.mock.calls.find(
      ([input, init]) => String(input).endsWith('/files') && init?.method === 'POST',
    )!;
    expect(JSON.parse(String(intent[1]?.body))).toEqual({
      expected_version: 7,
      file_name: file.name,
      mime_type: 'application/json',
      classification: 'DEMO_INTERNAL',
      byte_size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const put = routes.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(Array.from(new Uint8Array(put[1]?.body as ArrayBuffer))).toEqual(Array.from(bytes));
    expect(new Headers(intent[1]?.headers).get('X-CSRF-Token')).toBe('synthetic-migration-csrf');
    expect(new Headers(intent[1]?.headers).get('X-Company-Id')).toBe(
      session.profile.session.context.company_id,
    );
    await language('id-ID');
    expect(screen.getByRole('table', { name: 'Pratinjau hasil pemeriksaan' })).toBeVisible();
    expect(screen.getByLabelText('Batch impor')).toHaveValue(batchId);
  });

  it.each([
    ['DRAFT', 'Konsep', 'Draft'],
    ['FILE_UPLOADED', 'File diunggah', 'File uploaded'],
    ['MAPPED', 'Pemetaan siap', 'Mapping ready'],
    ['VALIDATING', 'Sedang diperiksa', 'Validating'],
    ['VALIDATED', 'Hasil pemeriksaan tersedia', 'Validation results available'],
    ['NEEDS_REVIEW', 'Menunggu pemeriksa', 'Awaiting review'],
    ['APPROVED', 'Disetujui', 'Approved'],
    ['COMMITTING', 'Sedang disimpan', 'Committing'],
    ['COMMITTED', 'Tersimpan', 'Committed'],
    ['RECONCILING', 'Sedang direkonsiliasi', 'Reconciling'],
    ['RECONCILED', 'Rekonsiliasi tersedia', 'Reconciliation available'],
    ['FAILED', 'Gagal', 'Failed'],
    ['CANCELLED', 'Dibatalkan', 'Cancelled'],
    ['SUPERSEDED', 'Digantikan', 'Superseded'],
  ])(
    'translates %s without changing its canonical value or refreshing data',
    async (status, id, en) => {
      const routes = mockRoutes(preview(status));
      mount();
      await selectBatch();
      expect(screen.getByRole('heading', { level: 2, name: id })).toBeVisible();
      const count = routes.mock.calls.length;
      await language('en-US');
      expect(screen.getByRole('heading', { level: 2, name: en })).toBeVisible();
      expect(screen.getByLabelText('Import batch')).toHaveValue(batchId);
      expect(routes).toHaveBeenCalledTimes(count);
      if (status === 'VALIDATING')
        expect(screen.getByText('Source validation is in progress.')).toHaveAttribute(
          'role',
          'status',
        );
    },
  );

  it.each([
    [
      'DRAFT',
      'Prepare mapping',
      'map',
      { profile: 'DEMO_PRODUCT_SKU_JSON_v1', mapping_version: 1 },
    ],
    ['MAPPED', 'Validate and request review', 'validate', {}],
    ['APPROVED', 'Commit approved Product/SKU', 'commit', {}],
    ['COMMITTED', 'Reconcile import results', 'reconcile', {}],
  ])(
    'retains the %s command, version, CSRF and idempotent payload in English',
    async (status, label, command, extra) => {
      const routes = mockRoutes(preview(status));
      mount();
      await selectBatch();
      await language('en-US');
      await userEvent.setup().click(screen.getByRole('button', { name: label }));
      await waitFor(() =>
        expect(routes.mock.calls.some(([input]) => String(input).endsWith(`/${command}`))).toBe(
          true,
        ),
      );
      const call = routes.mock.calls.find(([input]) => String(input).endsWith(`/${command}`))!;
      expect(call[1]?.method).toBe('POST');
      expect(JSON.parse(String(call[1]?.body))).toEqual({ expected_version: 7, ...extra });
      expect(new Headers(call[1]?.headers).get('Idempotency-Key')).toBeTruthy();
      expect(new Headers(call[1]?.headers).get('X-CSRF-Token')).toBe('synthetic-migration-csrf');
    },
  );

  it.each([
    ['wrong.txt', 1],
    ['empty.json', 0],
    ['oversize.json', 1048577],
  ])(
    'preserves file boundary validation and translates the %s error without upload',
    async (name, size) => {
      const routes = mockRoutes();
      mount();
      await selectBatch();
      const file = new File([new Uint8Array(size)], name, { type: 'application/json' });
      const user = userEvent.setup({ applyAccept: false });
      await user.upload(screen.getByLabelText('File JSON sintetis'), file);
      await user.click(screen.getByRole('button', { name: 'Unggah dan pindai' }));
      await screen.findByText('Pilih file JSON berukuran 1 byte sampai 1 MiB.');
      await language('en-US');
      expect(screen.getByText('Choose a JSON file between 1 byte and 1 MiB.')).toBeVisible();
      expect(screen.getByLabelText<HTMLInputElement>('Synthetic JSON file').files?.[0]).toBe(file);
      expect(
        routes.mock.calls.some(([, init]) => init?.method === 'POST' || init?.method === 'PUT'),
      ).toBe(false);
    },
  );

  it.each([
    ['VALIDATION_FAILED', 422, 'The file or fields do not meet the demo rules.'],
    ['FORBIDDEN', 403, 'This action is not permitted for this batch or scope.'],
    ['STATE_CONFLICT', 409, 'The batch state or version changed. Reload and review.'],
    ['INTERNAL_ERROR', 500, 'The action did not succeed.'],
  ])(
    'shows safe %s feedback in the latest language with canonical trace',
    async (code, status, text) => {
      const routes = mockRoutes();
      const base = routes.getMockImplementation()!;
      routes.mockImplementation(async (input, init) =>
        init?.method === 'POST' ? failure(code, status) : base(input, init),
      );
      mount();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Buat batch demo' }));
      await screen.findByText(new RegExp(requestId));
      const count = routes.mock.calls.length;
      await language('en-US');
      expect(
        screen.getByText(`${text} [${code}] HTTP ${status} request_id=${requestId}`),
      ).toBeVisible();
      expect(screen.queryByText(/private synthetic detail/)).not.toBeInTheDocument();
      expect(routes).toHaveBeenCalledTimes(count);
    },
  );

  it('retains the original create intent after an uncertain result, without retrying on locale change', async () => {
    const routes = mockRoutes();
    const base = routes.getMockImplementation()!;
    let posts = 0;
    routes.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && ++posts === 1) throw new TypeError('private synthetic detail');
      return base(input, init);
    });
    mount();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Buat batch demo' }));
    await screen.findByText('Tindakan belum berhasil.');
    await language('en-US');
    expect(screen.getByText('The action did not succeed.')).toBeVisible();
    expect(posts).toBe(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create demo batch' }));
    await screen.findByRole('region', { name: 'Batch details' });
    const calls = routes.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
      source_system: 'DEMO',
      source_version: '1',
      import_type: 'PRODUCT_SKU',
    });
    expect(calls[1]![1]?.body).toBe(calls[0]![1]?.body);
    expect(new Headers(calls[1]![1]?.headers).get('Idempotency-Key')).toBe(
      new Headers(calls[0]![1]?.headers).get('Idempotency-Key'),
    );
  });

  it('translates unavailable data and recovers through the existing explicit reload', async () => {
    const routes = mockRoutes();
    const base = routes.getMockImplementation()!;
    let failed = false;
    routes.mockImplementation(async (input, init) => {
      if (!failed && String(input).endsWith('/preview')) {
        failed = true;
        return failure('FORBIDDEN', 403);
      }
      return base(input, init);
    });
    mount();
    await screen.findByRole('option', { name: /^7c000000 -/ });
    await userEvent.setup().selectOptions(screen.getByLabelText('Batch impor'), batchId);
    await screen.findByText('Data impor belum tersedia. Periksa sesi dan konfigurasi demo.');
    await language('en-US');
    expect(
      screen.getByText('Import data is unavailable. Check the session and demo configuration.'),
    ).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reload' }));
    await screen.findByRole('region', { name: 'Batch details' });
    expect(screen.queryByText(/private synthetic detail/)).not.toBeInTheDocument();
  });

  it('preserves report generation parameters and translates a failed scanner/report notice', async () => {
    const routes = mockRoutes(preview('NEEDS_REVIEW'));
    mount();
    await selectBatch();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Buat laporan CSV privat' }));
    await screen.findByText(
      'Laporan belum berhasil. Periksa kapasitas dan ketersediaan pemindai sebelum membuat laporan kembali.',
    );
    const count = routes.mock.calls.length;
    await language('en-US');
    expect(
      screen.getByText(
        'The report did not succeed. Check capacity and scanner availability before generating it again.',
      ),
    ).toBeVisible();
    expect(routes).toHaveBeenCalledTimes(count);
    const call = routes.mock.calls.find(([input]) => String(input).endsWith('/report-jobs'))!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      report_code: 'MIGRATION_DEMO_PRODUCT_SKU_V1',
      format: 'CSV',
      parameters_json: { batch_id: batchId, expected_version: 7, definition_version: 1 },
    });
  });

  it('keeps the private CSV filename and bytes unchanged in English', async () => {
    const routes = mockRoutes(preview('NEEDS_REVIEW'));
    const base = routes.getMockImplementation()!;
    const csv = 'source_record_id,result\r\nDEMO:Product-User,VALID\r\n';
    routes.mockImplementation(async (input, init) => {
      const path = String(input);
      if ((init?.method ?? 'GET') === 'GET' && path.endsWith(`/report-jobs/${jobId}`))
        return response({ id: jobId, status: 'COMPLETED', output_attachment_id: attachmentId });
      if (path.endsWith(`/attachments/${attachmentId}/download`))
        return response({ download_url: `/api/v1/attachments/${attachmentId}/content` });
      if (path.endsWith(`/attachments/${attachmentId}/content`))
        return new Response(csv, { headers: { 'content-type': 'text/csv' } });
      return base(input, init);
    });
    let bytes: Blob | undefined, clicked: HTMLAnchorElement | undefined;
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(blob: Blob) {
          bytes = blob;
          return 'blob:synthetic-migration';
        }
        static override revokeObjectURL = vi.fn();
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- capture the clicked anchor
      clicked = this;
    });
    mount();
    await selectBatch();
    await language('en-US');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Generate private CSV report' }));
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Download CSV report' }));
    await waitFor(() => expect(clicked).toBeDefined());
    expect(clicked!.download).toBe('hasil-impor-demo.csv');
    expect(clicked!.href).toBe('blob:synthetic-migration');
    expect(Array.from(new Uint8Array(await bytes!.arrayBuffer()))).toEqual(
      Array.from(new TextEncoder().encode(csv)),
    );
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:synthetic-migration');
  });

  it.each([
    ['migration.manage', 'DRAFT', 'Prepare mapping'],
    ['migration.validate', 'MAPPED', 'Validate and request review'],
    ['migration.commit', 'APPROVED', 'Commit approved Product/SKU'],
    ['reconciliation.run', 'COMMITTED', 'Reconcile import results'],
    ['report.generate', 'NEEDS_REVIEW', 'Generate private CSV report'],
  ])('keeps the %s gate separate from localized labels', async (permission, status, label) => {
    session.profile.permissions = allPermissions.filter((p) => p !== permission);
    const routes = mockRoutes(preview(status));
    mount();
    await selectBatch();
    await language('en-US');
    expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument();
    if (permission === 'migration.manage')
      expect(screen.getByRole('button', { name: 'Create demo batch' })).toBeDisabled();
    expect(routes.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('does not read batches without migration.read', () => {
    session.profile.permissions = allPermissions.filter((p) => p !== 'migration.read');
    mount();
    expect(
      screen.queryByRole('heading', { name: 'Impor demo Product/SKU' }),
    ).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
