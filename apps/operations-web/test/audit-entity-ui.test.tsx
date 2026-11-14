// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuditPage from '../app/admin/audit/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-audit-navigation-token',
  profile: {
    permissions: ['audit.read', 'sales.order.read'],
    user: { id: 'ba000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ba000000-0000-4000-8000-000000000002',
      context: { company_id: 'ba000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));

const entityId = 'ba000000-0000-4000-8000-000000000004';
const auditId = 'ba000000-0000-4000-8000-000000000005';
const cursor = 'synthetic-opaque-second';
function row(entity_type = 'sales_order', entity_id = entityId) {
  return {
    id: auditId,
    occurred_at: '2026-11-02T00:00:00.000Z',
    actor_type: 'USER',
    actor_user_id: session.profile.user.id,
    action: 'sales.order.updated',
    entity_type,
    entity_id,
    request_id: 'synthetic-correlation',
    before_json: { secret: 'never-open-before' },
    after_json: { secret: 'never-open-after' },
  };
}
function response(rows = [row()], next: string | null = null) {
  return new Response(
    JSON.stringify({
      data: rows,
      meta: {
        next_cursor: next,
        request_id: 'synthetic-request',
        server_time: '2026-11-02T00:00:00.000Z',
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Tree() {
    return (
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <AuditPage />
        </LocaleProvider>
      </QueryClientProvider>
    );
  }
  return { ...render(<Tree />), Tree };
}

describe('PRD-RPT-003 / AC-AUD-01-02/04/06 audit source document links', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['audit.read', 'sales.order.read'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });

  it('uses entity ID and a fixed internal route without reading source documents or diff values', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response());
    mount();
    const link = await screen.findByRole('link', { name: /Buka dokumen/ });
    expect(link).toHaveAttribute('href', `/sales/orders/${entityId}`);
    expect(link).not.toHaveAttribute('href', expect.stringContaining(auditId));
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAccessibleName(`Buka dokumen (tab baru): sales_order ${entityId}`);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/api/v1/audit-logs?');
    expect(screen.queryByText('never-open-before')).not.toBeInTheDocument();
    expect(screen.queryByText('never-open-after')).not.toBeInTheDocument();
  });

  it('keeps applied filters and paging while locale changes, without an extra fetch', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      return response([row()], url.searchParams.has('cursor') ? null : cursor);
    });
    const user = userEvent.setup();
    mount();
    await screen.findByRole('link', { name: /Buka dokumen/ });
    await user.type(screen.getByLabelText('Aksi audit'), 'sales.order.updated');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() =>
      expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('action=sales.order.updated'),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(String(fetch.mock.calls.at(-1)?.[0])).toContain(`cursor=${cursor}`));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeDisabled(),
    );
    const count = fetch.mock.calls.length;
    await user.selectOptions(screen.getByRole('combobox', { name: /bahasa|language/i }), 'en-US');
    expect(await screen.findByRole('link', { name: /Open document \(new tab\)/ })).toHaveAttribute(
      'href',
      `/sales/orders/${entityId}`,
    );
    expect(screen.getByLabelText('Audit action')).toHaveValue('sales.order.updated');
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(count);
  });

  it('withholds unknown, malformed, or unauthorized destinations and removes revoked links', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      response([
        row(),
        { ...row('unknown'), id: 'unknown' },
        { ...row('sales_order', '../outside'), id: 'invalid' },
        { ...row('stock_transfer'), id: 'no-transfer-permission' },
      ]),
    );
    const view = mount();
    await screen.findByRole('link', { name: /Buka dokumen/ });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getAllByText('Tidak tersedia di sini')).toHaveLength(3);
    session.profile.permissions = ['audit.read'];
    view.rerender(<view.Tree />);
    await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
    await screen.findAllByText('Tidak tersedia di sini');
    expect(screen.queryByText('never-open-before')).not.toBeInTheDocument();
  });
});
