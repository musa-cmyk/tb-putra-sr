// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { canonicalBarcode, canonicalCode, canonicalName } from '../app/master/master-api';
import { ProductListContent } from '../app/master/products/product-list-workspace';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '70000000-0000-4000-8000-000000000001';
const categoryId = '70000000-0000-4000-8000-000000000002';
const brandId = '70000000-0000-4000-8000-000000000003';
const productId = '70000000-0000-4000-8000-000000000004';

const sessionState = vi.hoisted(() => ({
  accessToken: 'master-token',
  profile: {
    permissions: ['master.product.read', 'master.product.create'],
    session: { context: { company_id: '70000000-0000-4000-8000-000000000001' } },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '70000000-0000-4000-8000-000000000099',
      server_time: '2026-09-20T03:00:00.000Z',
      next_cursor: nextCursor,
    },
  };
}

function response(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
}

function requestUrl(input: RequestInfo | URL) {
  if (input instanceof Request) return input.url;
  return String(input);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request ? input.method : (init?.method ?? 'GET');
}

function requestSnapshot(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request
    ? input
    : new Request(new URL(String(input), 'http://localhost'), init);
}

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

const category = {
  id: categoryId,
  company_id: companyId,
  code: 'CAT',
  name: 'Cat Utama',
  active: true,
  version_no: 1,
  created_at: '2026-09-20T00:00:00.000Z',
  created_by: productId,
  updated_at: '2026-09-20T00:00:00.000Z',
  updated_by: null,
  deleted_at: null,
  parent_id: null,
  path_cache: null,
};

const brand = {
  ...category,
  id: brandId,
  code: 'BRAND',
  name: 'Merek Aman',
  description: null,
};

const product = {
  ...category,
  id: productId,
  code: 'PROD-01',
  name: 'Produk Aman',
  alias: null,
  category_id: categoryId,
  brand_id: brandId,
  description: null,
};

describe('F1-A.7 product master UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    sessionState.profile.permissions = ['master.product.read', 'master.product.create'];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = requestUrl(input);
      if (url.includes('/master/categories')) return response(envelope([category]));
      if (url.includes('/master/brands')) return response(envelope([brand]));
      if (url.includes('/master/products') && requestMethod(input, init) === 'POST')
        return response(envelope(product), 201);
      if (url.includes('/master/products')) return response(envelope([product], 'next-product'));
      return response({ error: { code: 'RESOURCE_NOT_FOUND', message: 'hidden' } }, 404);
    });
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('normalizes only according to the locked code/name/barcode rules', () => {
    expect(canonicalCode(' ab-01 ')).toBe('AB-01');
    expect(canonicalName('  Paku   Beton  ')).toBe('Paku Beton');
    expect(canonicalBarcode(' 0012300 ')).toBe('0012300');
  });

  it('renders product, references, status, filters, and stable pagination', async () => {
    render(<ProductListContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('link', { name: 'PROD-01' })).toBeVisible();
    expect(screen.getByText('Produk Aman')).toBeVisible();
    expect(screen.getByText('Cat Utama')).toBeVisible();
    expect(screen.getByText('Merek Aman')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Berikutnya' })).toBeEnabled();
    expect(screen.getByLabelText('Status')).toBeVisible();
  });

  it('normalizes create input and sends trusted company/idempotency headers', async () => {
    const user = userEvent.setup();
    render(<ProductListContent />, { wrapper: Wrapper });
    await screen.findByText('Produk Aman');
    await user.click(screen.getByRole('button', { name: 'Buat produk' }));
    await user.type(screen.getByLabelText('Kode'), ' prod-02 ');
    await user.type(screen.getByLabelText('Nama'), '  Produk   Baru ');
    await user.selectOptions(
      screen.getByLabelText('Kategori', { selector: 'select[name="category"]' }),
      categoryId,
    );
    await user.click(screen.getByRole('button', { name: 'Simpan' }));

    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input, init]) => requestMethod(input, init) === 'POST'),
      ).toBe(true),
    );
    const call = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([input, init]) => requestMethod(input, init) === 'POST');
    expect(call).toBeDefined();
    const request = call ? requestSnapshot(...call) : null;
    expect(request?.headers.get('X-Company-Id')).toBe(companyId);
    expect(request?.headers.get('Idempotency-Key')).toBeTruthy();
    await expect(request?.clone().json()).resolves.toMatchObject({
      code: 'PROD-02',
      name: 'Produk Baru',
      category_id: categoryId,
    });
  });

  it('hides create actions without the canonical permission', async () => {
    sessionState.profile.permissions = ['master.product.read'];
    render(<ProductListContent />, { wrapper: Wrapper });
    await screen.findByText('Produk Aman');
    expect(screen.queryByRole('button', { name: 'Buat produk' })).not.toBeInTheDocument();
  });

  it('renders a non-enumerating forbidden state without business rows', async () => {
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = requestUrl(input);
      if (url.includes('/master/products'))
        return response(
          {
            error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' },
            meta: { request_id: 'request-hidden' },
          },
          403,
        );
      return response(envelope([]));
    });
    render(<ProductListContent />, { wrapper: Wrapper });
    expect(await screen.findByText('Anda tidak memiliki izin untuk data ini.')).toBeVisible();
    expect(screen.queryByText('Produk Aman')).not.toBeInTheDocument();
  });
});
