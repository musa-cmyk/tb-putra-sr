// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { ProductDetailContent } from '../app/master/products/[productId]/product-detail';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '72000000-0000-4000-8000-000000000001';
const productId = '72000000-0000-4000-8000-000000000002';
const categoryId = '72000000-0000-4000-8000-000000000003';
const brandId = '72000000-0000-4000-8000-000000000004';
const unitId = '72000000-0000-4000-8000-000000000005';
const alternateUnitId = '72000000-0000-4000-8000-000000000011';
const skuId = '72000000-0000-4000-8000-000000000006';
const skuUnitId = '72000000-0000-4000-8000-000000000007';
const approvalId = '72000000-0000-4000-8000-000000000008';
let productPatchConflict = false;
let barcodeConflict = false;
let conversionPolicyMissing = false;

const sessionState = vi.hoisted(() => ({
  accessToken: 'detail-token',
  profile: {
    permissions: [
      'master.product.read',
      'master.product.update',
      'master.product.deactivate',
      'master.sku.read',
      'master.sku.create',
      'master.sku.update',
      'master.sku.deactivate',
      'master.sku_unit.read',
      'master.sku_unit.create',
      'master.sku_unit.update',
      'master.sku_unit.deactivate',
    ],
    session: { context: { company_id: '72000000-0000-4000-8000-000000000001' } },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));
vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <div data-testid="header" /> }));

function base(id: string, code: string, name: string) {
  return {
    id,
    company_id: companyId,
    code,
    name,
    active: true,
    version_no: 2,
    created_at: '2026-09-20T00:00:00.000Z',
    created_by: id,
    updated_at: '2026-09-20T00:00:00.000Z',
    updated_by: null,
    deleted_at: null,
  };
}
const category = { ...base(categoryId, 'CAT', 'Kategori'), parent_id: null, path_cache: null };
const brand = { ...base(brandId, 'BR', 'Merek'), description: null };
const unit = { ...base(unitId, 'BOX', 'Box'), dimension: 'COUNT', decimal_scale: 0 };
const alternateUnit = {
  ...base(alternateUnitId, 'PCS', 'Pieces'),
  dimension: 'COUNT',
  decimal_scale: 0,
};
const product = {
  ...base(productId, 'PRD', 'Produk Detail'),
  alias: null,
  category_id: categoryId,
  brand_id: brandId,
  description: null,
};
const sku = {
  id: skuId,
  company_id: companyId,
  product_id: productId,
  sku: 'SKU-DETAIL',
  barcode: null,
  base_unit_id: unitId,
  purchase_enabled: true,
  sales_enabled: true,
  active: true,
  version_no: 3,
  created_at: '2026-09-20T00:00:00.000Z',
  created_by: skuId,
  updated_at: '2026-09-20T00:00:00.000Z',
  updated_by: null,
  deleted_at: null,
};
const lineage = {
  sku: { id: skuId, sku: sku.sku, base_unit_id: unitId, version_no: 3 },
  revisions: [
    {
      id: skuUnitId,
      unit_id: unitId,
      unit_code: 'BOX',
      unit_name: 'Box',
      barcode: null,
      conversion_to_base: '1.00000000',
      revision_no: 1,
      effective_from: '2026-09-20T00:00:00.000Z',
      effective_to: null,
      supersedes_sku_unit_id: null,
      active: true,
      allow_sales: true,
      allow_purchase: true,
      version_no: 1,
      currently_effective: true,
    },
    {
      id: '72000000-0000-4000-8000-000000000012',
      unit_id: alternateUnitId,
      unit_code: 'PCS',
      unit_name: 'Pieces',
      barcode: null,
      conversion_to_base: '12.00000000',
      revision_no: 2,
      effective_from: '2026-09-19T00:00:00.000Z',
      effective_to: null,
      supersedes_sku_unit_id: null,
      active: true,
      allow_sales: true,
      allow_purchase: true,
      version_no: 2,
      currently_effective: true,
    },
    {
      id: '72000000-0000-4000-8000-000000000009',
      unit_id: alternateUnitId,
      unit_code: 'PCS',
      unit_name: 'Pieces',
      barcode: '00100',
      conversion_to_base: '6.00000000',
      revision_no: 1,
      effective_from: '2026-09-01T00:00:00.000Z',
      effective_to: '2026-09-19T00:00:00.000Z',
      supersedes_sku_unit_id: null,
      active: false,
      allow_sales: true,
      allow_purchase: false,
      version_no: 2,
      currently_effective: false,
    },
  ],
  pending: [
    {
      approval_request_id: approvalId,
      document_no: 'APR-F1A-001',
      status: 'PENDING',
      version_no: 1,
      action_code: 'master.sku_unit.supersede',
      requested_at: '2026-09-20T00:00:00.000Z',
      expires_at: null,
      proposed_change: {
        change_kind: 'SUPERSEDE',
        unit_id: unitId,
        conversion_to_base: '24.00000000',
        allow_sales: true,
        allow_purchase: true,
        effective_from: '2026-09-21T00:00:00.000Z',
        effective_to: null,
      },
    },
  ],
};

function envelope(data: unknown) {
  return {
    data,
    meta: { request_id: crypto.randomUUID(), server_time: '2026-09-20T00:00:00.000Z' },
  };
}
function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
}
function url(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : new URL(String(input), 'http://localhost').href;
}
function requestSnapshot(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request ? input : new Request(url(input), init);
}
function method(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request ? input.method : (init?.method ?? 'GET');
}
function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

describe('F1-A.7 product detail UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    productPatchConflict = false;
    barcodeConflict = false;
    conversionPolicyMissing = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const path = new URL(url(input)).pathname;
      const requestMethod = method(input, init);
      if (
        productPatchConflict &&
        method(input, init) === 'PATCH' &&
        path.endsWith(`/products/${productId}`)
      )
        return json({ error: { code: 'VERSION_CONFLICT', message: 'stale version' } }, 409);
      if (requestMethod === 'POST' && path.endsWith(`/products/${productId}/skus`))
        return json(envelope(sku), 201);
      if (
        requestMethod === 'POST' &&
        (path.endsWith(`/skus/${skuId}/deactivate`) || path.endsWith(`/skus/${skuId}/activate`))
      )
        return json(envelope({ ...sku, active: path.endsWith('/activate') }));
      if (path.endsWith(`/products/${productId}/skus`)) return json(envelope([sku]));
      if (path.endsWith(`/products/${productId}`)) return json(envelope(product));
      if (path.endsWith('/categories')) return json(envelope([category]));
      if (path.endsWith('/brands')) return json(envelope([brand]));
      if (path.endsWith('/units') && !path.includes(`/skus/${skuId}`))
        return json(envelope([unit, alternateUnit]));
      if (path.endsWith(`/skus/${skuId}/units`)) return json(envelope(lineage));
      if (path.endsWith('/barcodes/001234'))
        return json(
          envelope({
            registry_id: '72000000-0000-4000-8000-000000000010',
            company_id: companyId,
            barcode: '001234',
            target_type: 'SKU',
            target_id: skuId,
            target_version_no: 3,
            association_state: 'CURRENT',
            claimed_at: '2026-09-20T00:00:00.000Z',
            claimed_by: skuId,
          }),
        );
      if (
        requestMethod === 'POST' &&
        (path.endsWith(`/products/${productId}/deactivate`) ||
          path.endsWith(`/products/${productId}/activate`))
      )
        return json(envelope({ ...product, active: path.endsWith('/activate') }));
      if (
        requestMethod === 'POST' &&
        (path.includes('/units/requests') ||
          path.includes('/supersede-requests') ||
          path.includes('/deactivate-requests'))
      )
        return conversionPolicyMissing
          ? json(
              {
                error: { code: 'STATE_CONFLICT', message: 'No effective approval policy applies' },
              },
              409,
            )
          : json(envelope({ id: approvalId, document_no: 'APR-F1A-002' }), 201);
      if (barcodeConflict && requestMethod === 'POST' && path.endsWith('/barcode'))
        return json(
          { error: { code: 'BARCODE_ALREADY_CLAIMED', message: 'duplicate barcode' } },
          409,
        );
      if (requestMethod === 'POST' && path.endsWith('/barcode'))
        return json(envelope({ barcode: '001234', target_type: 'SKU' }));
      return json({ error: { code: 'NOT_MOCKED', message: path } }, 500);
    });
  });
  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('separates effective, historical, and pending approval revisions without direct approval', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    expect(await screen.findByRole('heading', { name: 'Efektif' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Riwayat' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Menunggu persetujuan' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'APR-F1A-001' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Setujui' })).not.toBeInTheDocument();
    expect(screen.getByText(/Unit dasar tidak dapat diganti/)).toBeVisible();
  });

  it('creates an alternate proposal and routes the decision to approval UI', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(screen.getByRole('button', { name: 'Ajukan unit alternatif' }));
    await user.selectOptions(screen.getByLabelText('Unit'), alternateUnitId);
    await user.type(screen.getByLabelText('Faktor ke unit dasar'), '12');
    await user.type(screen.getByLabelText('Efektif mulai'), '2026-09-21T08:00');
    await user.click(screen.getAllByRole('button', { name: 'Ajukan unit alternatif' }).at(-1)!);
    expect(await screen.findByText(/Proposal persetujuan berhasil dibuat/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'APR-F1A-002' })).toHaveAttribute(
      'href',
      `/approvals/${approvalId}`,
    );
  });

  it('explains a missing approval policy without stale-data reload guidance', async () => {
    conversionPolicyMissing = true;
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(screen.getByRole('button', { name: 'Ajukan unit alternatif' }));
    await user.selectOptions(screen.getByLabelText('Unit'), alternateUnitId);
    await user.type(screen.getByLabelText('Faktor ke unit dasar'), '12');
    await user.type(screen.getByLabelText('Efektif mulai'), '2026-09-21T08:00');
    await user.click(screen.getAllByRole('button', { name: 'Ajukan unit alternatif' }).at(-1)!);
    expect(await screen.findByText(/Belum ada kebijakan persetujuan yang berlaku/)).toBeVisible();
    expect(screen.queryByText(/Data sudah berubah/)).not.toBeInTheDocument();
  });

  it('creates and deactivates an SKU while keeping its base unit immutable', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Buat SKU' }));
    expect(screen.getByLabelText('Unit dasar')).toBeRequired();
    await user.type(screen.getByLabelText('Kode SKU'), ' sku-new ');
    await user.selectOptions(screen.getByLabelText('Unit dasar'), unitId);
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              method(input, init) === 'POST' &&
              new URL(url(input)).pathname.endsWith(`/products/${productId}/skus`),
          ),
      ).toBe(true),
    );
    const createCall = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(
        ([input, init]) =>
          method(input, init) === 'POST' &&
          new URL(url(input)).pathname.endsWith(`/products/${productId}/skus`),
      );
    const createRequest = createCall ? requestSnapshot(...createCall) : null;
    await expect(
      createRequest instanceof Request ? createRequest.clone().json() : undefined,
    ).resolves.toMatchObject({ sku: 'SKU-NEW', base_unit_id: unitId });

    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(screen.getByRole('button', { name: 'Ubah SKU' }));
    expect(screen.queryByLabelText('Unit dasar')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Batal' }));
    await user.click(screen.getAllByRole('button', { name: 'Nonaktifkan' }).at(-1)!);
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            new URL(url(input)).pathname.endsWith(`/skus/${skuId}/deactivate`),
          ),
      ).toBe(true),
    );
  });

  it('submits supersede and deactivation as approval proposals, never direct decisions', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(await screen.findByRole('button', { name: 'Ajukan revisi' }));
    fireEvent.change(screen.getByLabelText('Faktor ke unit dasar'), { target: { value: '24' } });
    fireEvent.change(screen.getByLabelText('Efektif mulai'), {
      target: { value: '2026-09-22T08:00' },
    });
    fireEvent.submit(screen.getByLabelText('Faktor ke unit dasar').closest('form')!);
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            new URL(url(input)).pathname.includes('/supersede-requests'),
          ),
      ).toBe(true),
    );
    await user.click(await screen.findByRole('button', { name: 'Ajukan penonaktifan' }));
    fireEvent.change(screen.getByLabelText('Efektif mulai'), {
      target: { value: '2026-09-23T08:00' },
    });
    fireEvent.submit(screen.getByLabelText('Efektif mulai').closest('form')!);
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            new URL(url(input)).pathname.includes('/deactivate-requests'),
          ),
      ).toBe(true),
    );
    expect(screen.queryByRole('button', { name: 'Setujui' })).not.toBeInTheDocument();
  });

  it('shows the canonical stale-version recovery message without overwriting data', async () => {
    productPatchConflict = true;
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Ubah produk' }));
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(await screen.findByText(/Data sudah berubah/)).toBeVisible();
  });

  it('updates and deactivates a product with optimistic concurrency metadata', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Ubah produk' }));
    const name = screen.getByLabelText('Nama');
    await user.clear(name);
    await user.type(name, 'Produk Baru');
    // RET-02: the "boleh diretur" flag starts ticked and is sent with the update.
    const returnable = screen.getByRole('checkbox', { name: 'Boleh diretur' });
    expect(returnable).toBeChecked();
    await user.click(returnable);
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              method(input, init) === 'PATCH' &&
              new URL(url(input)).pathname.endsWith(`/products/${productId}`),
          ),
      ).toBe(true),
    );
    const patchCall = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(
        ([input, init]) =>
          method(input, init) === 'PATCH' &&
          new URL(url(input)).pathname.endsWith(`/products/${productId}`),
      );
    const patchRequest = patchCall ? requestSnapshot(...patchCall) : null;
    expect(patchRequest?.headers.get('If-Match')).toBe('"v2"');
    expect(await patchRequest?.clone().json()).toMatchObject({ returnable: false });
    await user.click(await screen.findByRole('button', { name: 'Nonaktifkan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            new URL(url(input)).pathname.endsWith(`/products/${productId}/deactivate`),
          ),
      ).toBe(true),
    );
  });

  it('preserves a leading-zero SKU barcode and sends optimistic version metadata', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(screen.getAllByRole('button', { name: 'Tetapkan barcode' })[0]!);
    expect(screen.getByText(/tidak dapat digunakan ulang/)).toBeVisible();
    await user.type(screen.getAllByLabelText('Barcode').at(-1)!, '001234');
    await user.click(screen.getAllByRole('button', { name: 'Tetapkan barcode' })[1]!);
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              method(input, init) === 'POST' && new URL(url(input)).pathname.endsWith('/barcode'),
          ),
      ).toBe(true),
    );
    const call = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(
        ([input, init]) =>
          method(input, init) === 'POST' && new URL(url(input)).pathname.endsWith('/barcode'),
      );
    const request = call ? requestSnapshot(...call) : null;
    await expect(request?.clone().json()).resolves.toMatchObject({
      barcode: '001234',
      expected_version: 3,
    });
    expect(request?.headers.get('If-Match')).toBe('"v3"');
  });

  it('looks up a barcode without dropping leading zeroes', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.type(await screen.findByLabelText('Barcode'), '001234');
    await user.click(screen.getByRole('button', { name: 'Cari barcode' }));
    expect(await screen.findByText('001234')).toBeVisible();
    expect(screen.getByText(/SKU —/)).toBeVisible();
    expect(screen.getByText('CURRENT')).toBeVisible();
  });

  it('assigns an SKU-unit barcode and renders a permanent duplicate conflict safely', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={productId} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-DETAIL/ }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Tetapkan barcode' })).toHaveLength(3),
    );
    const assignButtons = screen.getAllByRole('button', { name: 'Tetapkan barcode' });
    await user.click(assignButtons.at(-1)!);
    await user.type(screen.getAllByLabelText('Barcode').at(-1)!, '000777');
    fireEvent.submit(screen.getAllByLabelText('Barcode').at(-1)!.closest('form')!);
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) => new URL(url(input)).pathname.includes('/sku-units/')),
      ).toBe(true),
    );

    barcodeConflict = true;
    await user.click(screen.getByRole('button', { name: /SKU-DETAIL/ }));
    await user.click(screen.getAllByRole('button', { name: 'Tetapkan barcode' })[0]!);
    await user.type(screen.getAllByLabelText('Barcode').at(-1)!, '000777');
    fireEvent.submit(screen.getAllByLabelText('Barcode').at(-1)!.closest('form')!);
    expect(await screen.findByText(/BARCODE_ALREADY_CLAIMED/)).toBeVisible();
    expect(
      within(screen.getAllByLabelText('Barcode').at(-1)!.closest('form')!).getByText(
        /tidak dapat digunakan ulang/,
      ),
    ).toBeVisible();
  });
});
