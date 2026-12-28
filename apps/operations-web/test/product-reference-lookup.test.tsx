// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { ProductListContent } from '../app/master/products/product-list-workspace';
import { ProductDetailContent } from '../app/master/products/[productId]/product-detail';
import { ReferenceSelect } from '../app/master/reference-select';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const ids = {
  company: '74000000-0000-4000-8000-000000000001',
  product: '74000000-0000-4000-8000-000000000002',
  first: '74000000-0000-4000-8000-000000000003',
  second: '74000000-0000-4000-8000-000000000004',
  sku: '74000000-0000-4000-8000-000000000005',
};
const session = vi.hoisted(() => ({
  accessToken: 'synthetic-lookup-token',
  profile: {
    user: { id: '74000000-0000-4000-8000-000000000010' },
    session: {
      id: '74000000-0000-4000-8000-000000000011',
      context: { company_id: '74000000-0000-4000-8000-000000000001' },
    },
    permissions: [
      'master.product.read',
      'master.product.create',
      'master.product.update',
      'master.sku.read',
      'master.sku.create',
      'master.sku_unit.create',
    ],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));

function row(id: string, name: string, active = true) {
  return {
    id,
    name,
    code: name,
    active,
    version_no: 1,
    company_id: ids.company,
    updated_at: '2026-11-01T00:00:00.000Z',
    parent_id: null,
    dimension: 'COUNT',
    decimal_scale: 0,
  };
}
const product = {
  ...row(ids.product, 'Synthetic product'),
  category_id: ids.second,
  brand_id: ids.second,
  alias: '',
  description: '',
};
const sku = {
  ...row(ids.sku, 'Synthetic SKU'),
  sku: 'SKU-SYNTHETIC',
  product_id: ids.product,
  base_unit_id: ids.first,
  barcode: null,
  sales_enabled: true,
  purchase_enabled: true,
};
function response(data: unknown, cursor: string | null = null, status = 200) {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        data,
        meta: {
          next_cursor: cursor,
          page_size: 100,
          request_id: 'synthetic',
          server_time: '2026-11-01T00:00:00.000Z',
        },
      }),
      { status, headers: { 'content-type': 'application/json' } },
    ),
  );
}
function failure() {
  return Promise.resolve(
    new Response(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'PRIVATE_DETAIL' } }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    }),
  );
}
let referenceFetch: (url: URL) => Promise<Response>;
let requests: Request[];
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}
function referenceRequests(kind: string) {
  return requests.filter((request) => new URL(request.url).pathname.endsWith(`/${kind}`));
}

beforeEach(() => {
  localStorage.clear();
  session.profile.session.context.company_id = ids.company;
  session.profile.session.id = '74000000-0000-4000-8000-000000000011';
  session.profile.permissions = [
    'master.product.read',
    'master.product.create',
    'master.product.update',
    'master.sku.read',
    'master.sku.create',
    'master.sku_unit.create',
  ];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  binding = bindAuthenticatedApiSession(session);
  requests = [];
  referenceFetch = (url) =>
    response(
      [
        row(
          url.searchParams.has('cursor') ? ids.second : ids.first,
          url.searchParams.has('cursor') ? 'SECOND' : 'FIRST',
        ),
      ],
      url.searchParams.has('cursor') ? null : 'opaque+/page=2',
    );
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const request =
      input instanceof Request
        ? input
        : new Request(new URL(String(input), 'http://localhost'), init);
    requests.push(request);
    const url = new URL(request.url);
    if (request.method !== 'GET')
      return response(request.method === 'POST' && url.pathname.endsWith('/skus') ? sku : product);
    if (/\/(categories|brands|units)$/.test(url.pathname)) return referenceFetch(url);
    if (url.pathname.endsWith('/unit-revisions'))
      return response({
        sku: { id: ids.sku, sku: sku.sku, base_unit_id: ids.first, version_no: 1 },
        revisions: [],
        pending_proposals: [],
      });
    if (url.pathname.endsWith('/skus')) return response([sku]);
    if (url.pathname.endsWith(`/${ids.product}`)) return response(product);
    if (url.pathname.endsWith('/products')) return response([product]);
    return failure();
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  binding.dispose();
  vi.restoreAllMocks();
});

describe('AC-MST-01-01 / AC-GEN-019 product reference lookup', () => {
  it.each([
    { label: 'Kategori', path: 'categories', name: 'category' },
    { label: 'Merek', path: 'brands', name: 'brand' },
  ])(
    'reaches page two in product creation without resetting inputs: $path',
    async ({ label, path, name }) => {
      const user = userEvent.setup();
      render(<ProductListContent />, { wrapper: Wrapper });
      await user.click(await screen.findByRole('button', { name: 'Buat produk' }));
      await user.type(screen.getByLabelText('Nama'), 'Unsubmitted draft');
      const select = screen.getByLabelText(label, { selector: `select[name="${name}"]` });
      const field = select.closest<HTMLElement>('.field')!;
      await screen.findAllByRole('option', { name: /FIRST.*FIRST/s });
      await user.click(within(field).getByRole('button', { name: `Berikutnya ${label}` }));
      await within(select).findByRole('option', { name: 'SECOND - SECOND' });
      await user.selectOptions(select, ids.second);
      expect(select).toHaveValue(ids.second);
      expect(screen.getByLabelText('Nama')).toHaveValue('Unsubmitted draft');
      const next = referenceRequests(path).find((request) =>
        new URL(request.url).searchParams.has('cursor'),
      );
      expect(new URL(next!.url).searchParams.get('cursor')).toBe('opaque+/page=2');
      expect(new URL(next!.url).searchParams.get('page_size')).toBe('100');
    },
  );

  it('preserves current category/brand IDs outside page one when editing and saving', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={ids.product} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Ubah produk' }));
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
    expect(screen.getByLabelText('Merek')).toHaveValue(ids.second);
    await user.clear(screen.getByLabelText('Nama'));
    await user.type(screen.getByLabelText('Nama'), 'Edited draft');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() => expect(requests.some((request) => request.method === 'PATCH')).toBe(true));
    const patch = requests.find((request) => request.method === 'PATCH')!;
    await expect(patch.clone().json()).resolves.toMatchObject({
      category_id: ids.second,
      brand_id: ids.second,
      name: 'Edited draft',
    });
  });

  it('reaches page two for base units before creating an SKU', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={ids.product} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Buat SKU' }));
    await user.type(screen.getByLabelText('Kode SKU'), 'new-sku');
    await user.click(screen.getByRole('button', { name: 'Berikutnya Unit dasar' }));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
    await user.selectOptions(screen.getByLabelText('Unit dasar'), ids.second);
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() => expect(requests.some((request) => request.method === 'POST')).toBe(true));
    await expect(
      requests
        .find((request) => request.method === 'POST')!
        .clone()
        .json(),
    ).resolves.toMatchObject({ base_unit_id: ids.second, sku: 'NEW-SKU' });
  });

  it('reaches page two for an alternate unit proposal without changing approval policy', async () => {
    const user = userEvent.setup();
    render(<ProductDetailContent productId={ids.product} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: /SKU-SYNTHETIC/ }));
    await user.click(screen.getByRole('button', { name: 'Ajukan unit alternatif' }));
    await user.click(screen.getByRole('button', { name: 'Berikutnya Unit' }));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
    await user.selectOptions(screen.getByLabelText('Unit'), ids.second);
    expect(screen.getByLabelText('Unit')).toHaveValue(ids.second);
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('applies a page-two reference as the canonical product filter ID', async () => {
    const user = userEvent.setup();
    render(<ProductListContent />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Berikutnya Kategori' }));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
    await user.selectOptions(screen.getByLabelText('Kategori'), ids.second);
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() =>
      expect(
        requests.some(
          (request) => new URL(request.url).searchParams.get('category_id') === ids.second,
        ),
      ).toBe(true),
    );
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
  });
});

function lookup(defaultValue = '') {
  return (
    <ReferenceSelect
      context={{
        accessToken: session.accessToken,
        companyId: session.profile.session.context.company_id,
      }}
      kind="category"
      label="Kategori"
      name="category"
      defaultValue={defaultValue}
    />
  );
}

describe('AC-GEN-019 bounded reference picker state', () => {
  it('withholds cached option labels after a failed refresh while retaining only the draft ID', async () => {
    const user = userEvent.setup();
    referenceFetch = () => response([row(ids.first, 'PRIVATE LABEL')]);
    render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'PRIVATE LABEL - PRIVATE LABEL' });
    await user.selectOptions(screen.getByLabelText('Kategori'), ids.first);
    referenceFetch = () => failure();
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['master-reference-options'] });
    });
    await screen.findByRole('button', { name: 'Coba lagi Kategori' });
    expect(screen.queryByRole('option', { name: /PRIVATE LABEL/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.first);
    expect(screen.getByRole('option', { name: ids.first })).toHaveProperty('selected', true);
  });

  it('does not reuse options or request more data after product read permission is revoked', async () => {
    const user = userEvent.setup();
    const view = render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.selectOptions(screen.getByLabelText('Kategori'), ids.first);
    const count = requests.length;
    session.profile.permissions = [];
    view.rerender(lookup());
    expect(screen.queryByRole('option', { name: 'FIRST - FIRST' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Kategori')).toHaveValue('');
    // Without a page to go to there is nothing to search or page through.
    expect(screen.queryByLabelText('Cari Kategori')).not.toBeInTheDocument();
    expect(requests).toHaveLength(count);
    expect(screen.queryByRole('button', { name: 'Berikutnya Kategori' })).not.toBeInTheDocument();
  });

  it('loads only one page per action, supports previous, and retains selection during search', async () => {
    const user = userEvent.setup();
    referenceFetch = (url) =>
      response(
        [
          row(
            url.searchParams.has('cursor') ? ids.second : ids.first,
            url.searchParams.has('cursor') ? 'SECOND' : 'FIRST',
          ),
        ],
        url.searchParams.has('cursor') ? null : 'opaque+/page=2',
      );
    render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    expect(referenceRequests('categories')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
    expect(referenceRequests('categories')).toHaveLength(2);
    await user.selectOptions(screen.getByLabelText('Kategori'), ids.second);
    await user.type(screen.getByLabelText('Cari Kategori'), 'A');
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
    expect(screen.getByRole('option', { name: 'SECOND - SECOND' })).toHaveProperty(
      'selected',
      true,
    );
    const request = referenceRequests('categories').at(-1)!;
    expect(new URL(request.url).searchParams.get('search')).toBe('A');
    expect(new URL(request.url).searchParams.has('cursor')).toBe(false);
    expect(screen.getByRole('button', { name: 'Sebelumnya Kategori' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Berikutnya Kategori' })).toBeDisabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Sebelumnya Kategori' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Sebelumnya Kategori' })).toBeDisabled(),
    );
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
  });

  it('retains a current ID while reference loading is deferred, then submits that same ID', async () => {
    let resolve!: (response: Response) => void;
    referenceFetch = () =>
      new Promise<Response>((done) => {
        resolve = done;
      });
    const submit = vi.fn();
    const user = userEvent.setup();
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit(new FormData(event.currentTarget).get('category'));
        }}
      >
        {lookup(ids.second)}
        <button>Save draft test</button>
      </form>,
      { wrapper: Wrapper },
    );
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
    await act(async () => resolve(await response([row(ids.first, 'FIRST')], 'cursor2')));
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
    await user.click(screen.getByRole('button', { name: 'Save draft test' }));
    expect(submit).toHaveBeenCalledWith(ids.second);
  });

  it('ignores a late search response and keeps the selected ID', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    referenceFetch = (url) =>
      url.searchParams.get('search') === 'A'
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : response([row(ids.first, url.searchParams.get('search') ?? 'FIRST')], 'more');
    render(lookup(ids.second), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.type(screen.getByLabelText('Cari Kategori'), 'A');
    await waitFor(() => expect(resolve).toBeDefined());
    await user.type(screen.getByLabelText('Cari Kategori'), 'B');
    await screen.findByRole('option', { name: 'AB - AB' });
    await act(async () => resolve(await response([row(ids.first, 'LATE')], 'wrong-cursor')));
    expect(screen.queryByRole('option', { name: 'LATE - LATE' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.second);
  });

  it('retries a failed page without dropping the selected value or changing cursor/search', async () => {
    const user = userEvent.setup();
    let fail = true;
    referenceFetch = (url) =>
      url.searchParams.has('cursor')
        ? fail
          ? failure()
          : response([row(ids.second, 'SECOND')])
        : response([row(ids.first, 'FIRST')], 'cursor2');
    render(lookup(ids.first), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.type(screen.getByLabelText('Cari Kategori'), 'X');
    await user.click(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    await screen.findByRole('button', { name: 'Coba lagi Kategori' });
    expect(screen.queryByText('PRIVATE_DETAIL')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.first);
    const failedUrl = requests.at(-1)!.url;
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Coba lagi Kategori' }));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
    expect(requests.at(-1)!.url).toBe(failedUrl);
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.first);
  });

  it('blocks a repeated cursor without fetching in a loop or accepting failed-page options', async () => {
    const user = userEvent.setup();
    referenceFetch = (url) =>
      response(
        [row(ids.first, url.searchParams.has('cursor') ? 'INVALID PAGE' : 'FIRST')],
        'cycle',
      );
    render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.click(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    await screen.findByRole('button', { name: 'Coba lagi Kategori' });
    expect(screen.getByRole('button', { name: 'Berikutnya Kategori' })).toBeDisabled();
    expect(screen.queryByRole('option', { name: /INVALID PAGE/ })).not.toBeInTheDocument();
    expect(referenceRequests('categories')).toHaveLength(2);
  });

  it('deduplicates repeated next clicks while a page is still pending', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    referenceFetch = (url) =>
      url.searchParams.has('cursor')
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : response([row(ids.first, 'FIRST')], 'cursor2');
    render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.dblClick(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    expect(referenceRequests('categories')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Berikutnya Kategori' })).toBeDisabled();
    await act(async () => resolve(await response([row(ids.second, 'SECOND')])));
    await screen.findByRole('option', { name: 'SECOND - SECOND' });
  });

  it('preserves inactive existing choices while excluding inactive new choices', async () => {
    referenceFetch = () => response([row(ids.first, 'INACTIVE', false), row(ids.second, 'ACTIVE')]);
    const view = render(lookup(ids.first), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'INACTIVE - INACTIVE (Tidak aktif)' });
    expect(screen.getByLabelText('Kategori')).toHaveValue(ids.first);
    view.unmount();
    render(
      <ReferenceSelect
        context={{ accessToken: session.accessToken, companyId: ids.company }}
        kind="category"
        label="Kategori"
        activeOnly
      />,
      { wrapper: Wrapper },
    );
    await screen.findByRole('option', { name: 'ACTIVE - ACTIVE' });
    expect(screen.queryByRole('option', { name: /INACTIVE/ })).not.toBeInTheDocument();
  });

  it('clears old selection/search/cursor and rejects late options after a company/session change', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    referenceFetch = (url) =>
      url.searchParams.has('cursor')
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : response([row(ids.first, 'FIRST')], 'cursor2');
    const view = render(lookup(), { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'FIRST - FIRST' });
    await user.selectOptions(screen.getByLabelText('Kategori'), ids.first);
    await user.click(screen.getByRole('button', { name: 'Berikutnya Kategori' }));
    session.profile.session.context.company_id = '74000000-0000-4000-8000-000000000099';
    session.profile.session.id = '74000000-0000-4000-8000-000000000098';
    referenceFetch = () => response([row(ids.second, 'NEW COMPANY')]);
    const start = requests.length;
    view.rerender(lookup());
    expect(screen.getByLabelText('Kategori')).toHaveValue('');
    await screen.findByRole('option', { name: 'NEW COMPANY - NEW COMPANY' });
    expect(
      requests
        .slice(start)
        .every(
          (request) =>
            request.headers.get('X-Company-Id') === session.profile.session.context.company_id &&
            !new URL(request.url).searchParams.has('cursor'),
        ),
    ).toBe(true);
    await act(async () => resolve(await response([row(ids.first, 'OLD LATE')])));
    expect(screen.queryByRole('option', { name: /OLD LATE/ })).not.toBeInTheDocument();
  });
});
