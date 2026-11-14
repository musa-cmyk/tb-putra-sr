// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuditPage from '../app/admin/audit/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-audit-token',
  profile: {
    permissions: ['audit.read'],
    user: { id: '74000000-0000-4000-8000-000000000001' },
    session: {
      id: '74000000-0000-4000-8000-000000000002',
      context: { company_id: '74000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));

const entityId = '74000000-0000-4000-8000-000000000004';
const actorId = '74000000-0000-4000-8000-000000000005';
const nextCursor = 'opaque+cursor/=second';
function row(action: string) {
  return {
    id: action,
    occurred_at: '2026-10-29T00:00:00.000Z',
    actor_type: 'USER',
    actor_user_id: actorId,
    action,
    entity_type: 'category',
    entity_id: entityId,
    request_id: entityId,
    before_json: { secret: 'hidden-before' },
    after_json: { secret: 'hidden-after' },
  };
}
function response(action: string, cursor: string | null = null) {
  return new Response(
    JSON.stringify({
      data: [row(action)],
      meta: {
        next_cursor: cursor,
        request_id: entityId,
        server_time: '2026-10-29T00:00:00.000Z',
        page_size: 1,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function query(input: RequestInfo | URL) {
  return new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
    .searchParams;
}
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <AuditPage />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

describe('CTL-07 / AC-AUD-01-01/03 / AC-GEN-019 audit UI', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['audit.read'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });

  it('repro: preserves next_cursor metadata and follows the opaque cursor', async () => {
    const calls: URLSearchParams[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const params = query(input);
      calls.push(params);
      return response(
        params.has('cursor') ? 'fixture.second' : 'fixture.first',
        params.has('cursor') ? null : nextCursor,
      );
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.first');
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('fixture.second');
    expect(calls.at(-1)?.get('cursor')).toBe(nextCursor);
    expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Halaman sebelumnya' }));
    await screen.findByText('fixture.first');
    await waitFor(() => expect(calls.at(-1)?.has('cursor')).toBe(false));
    expect(screen.queryByText('hidden-before')).not.toBeInTheDocument();
    expect(screen.queryByText('hidden-after')).not.toBeInTheDocument();
  });

  it('repro: offers only the four supported audit filters and sends exact values', async () => {
    const calls: URLSearchParams[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls.push(query(input));
      return response('fixture.filtered');
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.filtered');
    await user.type(screen.getByLabelText('Aksi audit'), 'master.category.changed');
    await user.type(screen.getByLabelText('Jenis entitas'), 'category');
    await user.type(screen.getByLabelText('ID entitas'), entityId);
    await user.type(screen.getByLabelText('ID pengguna pelaku'), actorId);
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(calls.at(-1)?.get('actor_user_id')).toBe(actorId));
    expect(Object.fromEntries(calls.at(-1)!)).toEqual({
      limit: '50',
      action: 'master.category.changed',
      entity_type: 'category',
      entity_id: entityId,
      actor_user_id: actorId,
    });
    expect(screen.queryByRole('button', { name: /export|ekspor/i })).not.toBeInTheDocument();
  });

  it('retains applied filters across pages and resets cursor/history when filters change or clear', async () => {
    const calls: URLSearchParams[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const p = query(input);
      calls.push(p);
      return response(
        p.has('cursor') ? 'fixture.page2' : 'fixture.page1',
        p.has('cursor') ? null : nextCursor,
      );
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.page1');
    await user.type(screen.getByLabelText('Aksi audit'), 'one');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(calls.at(-1)?.get('action')).toBe('one'));
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('fixture.page2');
    expect(calls.at(-1)?.get('action')).toBe('one');
    await user.type(screen.getByLabelText('Jenis entitas'), 'category');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(calls.at(-1)?.get('entity_type')).toBe('category'));
    expect(calls.at(-1)?.has('cursor')).toBe(false);
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('fixture.page2');
    expect(calls.at(-1)?.get('entity_type')).toBe('category');
    await user.click(screen.getByRole('button', { name: 'Hapus filter' }));
    await waitFor(() => expect(Object.fromEntries(calls.at(-1)!)).toEqual({ limit: '50' }));
    expect(screen.getByLabelText('Aksi audit')).toHaveValue('');
  });

  it('does not let a late response replace the newer filter results', async () => {
    let release: (() => void) | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const action = query(input).get('action');
      if (action === 'old')
        return new Promise<Response>((resolve) => {
          release = () => resolve(response('fixture.old'));
        });
      return Promise.resolve(response(action === 'new' ? 'fixture.new' : 'fixture.initial'));
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.initial');
    const field = screen.getByLabelText('Aksi audit');
    await user.type(field, 'old');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(release).toBeDefined());
    await user.clear(field);
    await user.type(field, 'new');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await screen.findByText('fixture.new');
    await act(async () => {
      release?.();
    });
    expect(screen.getByText('fixture.new')).toBeVisible();
    expect(screen.queryByText('fixture.old')).not.toBeInTheDocument();
  });

  it('does not fetch audit data without audit.read', async () => {
    session.profile.permissions = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    mount();
    expect(
      await screen.findByText('Anda tidak memiliki izin untuk membuka halaman ini.'),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hides cached rows immediately when the read permission is removed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('fixture.authorized'));
    const view = mount();
    await screen.findByText('fixture.authorized');
    session.profile.permissions = [];
    view.rerender(
      <QueryClientProvider client={view.client}>
        <LocaleProvider>
          <AuditPage />
        </LocaleProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('fixture.authorized')).not.toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['FORBIDDEN', 403],
    ['SCOPE_FORBIDDEN', 403],
    ['RESOURCE_NOT_FOUND', 404],
  ] as const)('does not expose server detail or data on %s', async (code, status) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code, message: 'hidden-SQL-detail' },
          meta: { request_id: entityId },
        }),
        { status, headers: { 'content-type': 'application/json' } },
      ),
    );
    mount();
    await screen.findByRole('alert');
    expect(screen.queryByText('hidden-SQL-detail')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeDisabled();
  });

  it('retains filters during a network failure and recovers only via explicit retry', async () => {
    const calls: URLSearchParams[] = [];
    let fail = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const p = query(input);
      calls.push(p);
      if (p.has('action') && fail) throw new TypeError('synthetic network failure');
      return response(p.has('action') ? 'fixture.recovered' : 'fixture.initial');
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.initial');
    await user.type(screen.getByLabelText('Aksi audit'), 'filtered');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await screen.findByText('Jejak audit tidak dapat dimuat.');
    expect(screen.queryByText('fixture.initial')).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    await screen.findByText('fixture.recovered');
    expect(calls.at(-1)?.get('action')).toBe('filtered');
  });

  it('keeps safe filter input while switching the existing locale to English', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('fixture.localized'));
    const user = userEvent.setup();
    mount();
    await screen.findByText('fixture.localized');
    await user.type(screen.getByLabelText('Aksi audit'), 'one');
    await user.selectOptions(screen.getByLabelText('Bahasa'), 'en-US');
    expect(screen.getByLabelText('Audit action')).toHaveValue('one');
    expect(screen.getByRole('button', { name: 'Apply filters' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeVisible();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('withholds cached rows when revalidation is denied by the server', async () => {
    let denied = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      denied
        ? new Response(
            JSON.stringify({
              error: { code: 'FORBIDDEN', message: 'hidden' },
              meta: { request_id: entityId },
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          )
        : response('fixture.cached'),
    );
    const view = mount();
    await screen.findByText('fixture.cached');
    denied = true;
    await act(async () => {
      await view.client.invalidateQueries({ queryKey: ['audit'] });
    });
    await screen.findByRole('alert');
    expect(screen.queryByText('fixture.cached')).not.toBeInTheDocument();
  });
});
