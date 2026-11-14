// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { ReferenceMasterContent } from '../app/master/reference/reference-workspace';

const sessionState = vi.hoisted(() => ({
  accessToken: 'synthetic-reference-read-token',
  profile: {
    user: { id: '73000000-0000-4000-8000-000000000010' },
    session: {
      id: '73000000-0000-4000-8000-000000000011',
      context: { company_id: '73000000-0000-4000-8000-000000000001' },
    },
    permissions: ['master.category.read', 'master.brand.read', 'master.unit.read'],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

const tabs = [
  { name: 'Kategori', path: 'categories' },
  { name: 'Merek', path: 'brands' },
  { name: 'Unit', path: 'units' },
] as const;
type Fetcher = (url: URL) => Promise<Response>;
let fetcher: Fetcher;
let requests: URL[];
let client: QueryClient;

function page(name: string, cursor: string | null = null) {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        data: [
          {
            id: '73000000-0000-4000-8000-000000000002',
            company_id: sessionState.profile.session.context.company_id,
            code: 'SYNTHETIC',
            name,
            active: true,
            version_no: 1,
            parent_id: null,
            dimension: 'COUNT',
            decimal_scale: 0,
          },
        ],
        meta: {
          request_id: 'synthetic-request',
          server_time: '2026-11-01T12:00:00.000Z',
          page_size: 100,
          next_cursor: cursor,
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  );
}

function failure(status = 503, code = 'UNAVAILABLE') {
  return Promise.resolve(
    new Response(
      JSON.stringify({ error: { code, message: 'PRIVATE_DIAGNOSTIC_NOT_FOR_DISPLAY' } }),
      { status, headers: { 'content-type': 'application/json' } },
    ),
  );
}

function deferredPage() {
  let resolve!: (value: Response | PromiseLike<Response>) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { promise, resolve };
}

function LanguageControl() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English test control</button>;
}

function mount() {
  const ui = () => (
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <LanguageControl />
        <ReferenceMasterContent />
      </QueryClientProvider>
    </LocaleProvider>
  );
  const view = render(ui());
  return { ...view, refresh: () => view.rerender(ui()) };
}

beforeEach(() => {
  localStorage.clear();
  requests = [];
  sessionState.profile.session.context.company_id = '73000000-0000-4000-8000-000000000001';
  sessionState.profile.session.id = '73000000-0000-4000-8000-000000000011';
  sessionState.profile.permissions = [
    'master.category.read',
    'master.brand.read',
    'master.unit.read',
  ];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetcher = (url) => page(`${url.pathname.split('/').at(-1)} first`, 'opaque+/cursor=2');
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url);
    return fetcher(url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe('PRD-ADM-001 / AC-GEN-019 reference cursor pagination', () => {
  it.each(tabs)('navigates next/previous with the opaque API cursor: $path', async (tab) => {
    const user = userEvent.setup();
    fetcher = (url) => {
      const kind = url.pathname.split('/').at(-1);
      return page(
        `${kind} ${url.searchParams.has('cursor') ? 'second' : 'first'}`,
        url.searchParams.has('cursor') ? null : 'opaque+/cursor=2',
      );
    };
    mount();
    await user.click(screen.getByRole('tab', { name: tab.name }));
    expect(await screen.findByText(`${tab.path} first`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    expect(await screen.findByText(`${tab.path} second`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Berikutnya' })).toBeDisabled();
    const nextRequest = requests.find(
      (url) => url.pathname.endsWith(`/${tab.path}`) && url.searchParams.has('cursor'),
    );
    expect(nextRequest?.searchParams.get('cursor')).toBe('opaque+/cursor=2');
    expect(nextRequest?.searchParams.get('page_size')).toBe('100');
    await user.click(screen.getByRole('button', { name: 'Sebelumnya' }));
    expect(await screen.findByText(`${tab.path} first`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
  });

  it('resets cursor atomically on search/status changes and keeps both filters while paging', async () => {
    const user = userEvent.setup();
    fetcher = (url) =>
      page(
        `row ${url.searchParams.get('search') ?? '-'} ${url.searchParams.get('active') ?? '-'} ${url.searchParams.get('cursor') ?? 'first'}`,
        'cursor2',
      );
    mount();
    await screen.findByText('row - - first');
    await user.selectOptions(screen.getByLabelText('Status'), 'false');
    await screen.findByText('row - false first');
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await screen.findByText('row - false cursor2');
    await user.type(screen.getByLabelText('Cari'), 'A');
    await screen.findByText('row A false first');
    expect(
      requests.some(
        (url) => url.searchParams.get('search') === 'A' && url.searchParams.has('cursor'),
      ),
    ).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await screen.findByText('row A false cursor2');
    await user.selectOptions(screen.getByLabelText('Status'), 'true');
    await screen.findByText('row A true first');
    expect(
      requests.some(
        (url) => url.searchParams.get('active') === 'true' && url.searchParams.has('cursor'),
      ),
    ).toBe(false);
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
  });

  it('resets cursor when switching reference tabs', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText('categories first');
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await waitFor(() => expect(requests.some((url) => url.searchParams.has('cursor'))).toBe(true));
    await user.click(screen.getByRole('tab', { name: 'Merek' }));
    await screen.findByText('brands first');
    expect(
      requests
        .filter((url) => url.pathname.endsWith('/brands'))
        .every((url) => !url.searchParams.has('cursor')),
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
  });

  it('does not replace a newer filter with a late search result', async () => {
    const user = userEvent.setup();
    const late = deferredPage();
    fetcher = (url) =>
      url.searchParams.get('search') === 'A'
        ? late.promise
        : page(url.searchParams.get('search') ?? 'initial');
    mount();
    await screen.findByText('initial');
    await user.type(screen.getByLabelText('Cari'), 'A');
    await waitFor(() =>
      expect(requests.some((url) => url.searchParams.get('search') === 'A')).toBe(true),
    );
    await user.type(screen.getByLabelText('Cari'), 'B');
    await screen.findByText('AB');
    await act(async () => late.resolve(await page('late A', 'wrong-cursor')));
    expect(screen.queryByText('late A')).not.toBeInTheDocument();
    expect(screen.getByText('AB')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Berikutnya' })).toBeDisabled();
  });

  it('isolates a late page response after changing tab and blocks repeated next while fetching', async () => {
    const user = userEvent.setup();
    const late = deferredPage();
    fetcher = (url) =>
      url.searchParams.has('cursor')
        ? late.promise
        : page(`${url.pathname.split('/').at(-1)} first`, 'cursor2');
    mount();
    await screen.findByText('categories first');
    await user.dblClick(screen.getByRole('button', { name: 'Berikutnya' }));
    expect(requests.filter((url) => url.searchParams.has('cursor'))).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Berikutnya' })).toBeDisabled();
    await user.click(screen.getByRole('tab', { name: 'Unit' }));
    await screen.findByText('units first');
    await act(async () => late.resolve(await page('late category page', 'wrong-cursor')));
    expect(screen.queryByText('late category page')).not.toBeInTheDocument();
    expect(screen.getByText('units first')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
  });

  it.each(['network', 'server'] as const)(
    'retries a failed page with exactly the same cursor and filters: %s',
    async (mode) => {
      const user = userEvent.setup();
      let fail = true;
      fetcher = (url) => {
        if (!url.searchParams.has('cursor')) return page('valid first', 'cursor2');
        if (fail)
          return mode === 'network'
            ? Promise.reject(new TypeError('Synthetic offline'))
            : failure();
        return page('recovered second');
      };
      mount();
      await screen.findByText('valid first');
      await user.type(screen.getByLabelText('Cari'), 'A');
      await user.selectOptions(screen.getByLabelText('Status'), 'false');
      await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
      await screen.findByText('Data tidak dapat dimuat. Coba lagi tanpa mengubah data tersimpan.');
      expect(screen.queryByText('valid first')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Berikutnya' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeEnabled();
      const failedUrl = requests.at(-1)?.href;
      fail = false;
      await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
      await screen.findByText('recovered second');
      expect(requests.at(-1)?.href).toBe(failedUrl);
      expect(screen.getByLabelText('Cari')).toHaveValue('A');
      expect(screen.getByLabelText('Status')).toHaveValue('false');
      await user.click(screen.getByRole('button', { name: 'Sebelumnya' }));
      await screen.findByText('valid first');
    },
  );

  it('hides cached rows after a failed refresh and retains the valid cursor for retry', async () => {
    const user = userEvent.setup();
    let fail = false;
    fetcher = () => (fail ? failure(403, 'FORBIDDEN') : page('cached private row', 'cursor2'));
    mount();
    await screen.findByText('cached private row');
    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['master-references'] });
    });
    await waitFor(() => expect(screen.queryByText('cached private row')).not.toBeInTheDocument());
    expect(screen.queryByText('PRIVATE_DIAGNOSTIC_NOT_FOR_DISPLAY')).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    await screen.findByText('cached private row');
    expect(requests.at(-1)?.searchParams.has('cursor')).toBe(false);
  });

  it('resets cursor and isolates cached rows when company/session changes', async () => {
    const user = userEvent.setup();
    fetcher = (url) =>
      page(
        url.searchParams.has('cursor')
          ? 'old second'
          : `scope ${sessionState.profile.session.context.company_id}`,
        'cursor2',
      );
    const view = mount();
    await screen.findByText('scope 73000000-0000-4000-8000-000000000001');
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await screen.findByText('old second');
    const index = requests.length;
    sessionState.profile.session.context.company_id = '73000000-0000-4000-8000-000000000099';
    sessionState.profile.session.id = '73000000-0000-4000-8000-000000000098';
    view.refresh();
    expect(screen.queryByText('old second')).not.toBeInTheDocument();
    await screen.findByText('scope 73000000-0000-4000-8000-000000000099');
    expect(requests.slice(index).every((url) => !url.searchParams.has('cursor'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeDisabled();
  });

  it('does not show cached rows or navigation after all read permissions are revoked', async () => {
    const view = mount();
    await screen.findByText('categories first');
    sessionState.profile.permissions = [];
    view.refresh();
    expect(screen.queryByText('categories first')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Berikutnya' })).not.toBeInTheDocument();
    expect(screen.getByText('Anda tidak memiliki izin untuk data ini.')).toBeVisible();
  });

  it('uses existing ID/EN labels for pagination and retry without resetting state', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText('categories first');
    await user.type(screen.getByLabelText('Cari'), 'A');
    await user.click(screen.getByRole('button', { name: 'English test control' }));
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.getByLabelText('Search')).toHaveValue('A');
  });
});
