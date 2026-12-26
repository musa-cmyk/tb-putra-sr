// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OwnerDirect } from '../app/approvals/owner-direct';
import { apiRequest } from '../app/lib/api';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  accessToken: 'owner-token',
  profile: {
    user: { id: 'owner' },
    permissions: ['approval.owner.direct'],
    session: { context: { company_id: 'company' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const respond = (data: unknown, status = 200) =>
  new Response(
    JSON.stringify(
      status < 300
        ? { data, meta: { request_id: 'x', server_time: '2026-12-26T05:00:00.000Z' } }
        : { error: { code: 'STATE_CONFLICT', message: 'Data sudah berubah.' } },
    ),
    { status, headers: { 'content-type': 'application/json' } },
  );
const item = (over: Record<string, unknown> = {}) => ({
  id: 'request-1',
  document_no: 'APR-1',
  version_no: 1,
  maker: { id: 'owner' },
  action_code: 'master.price_list.activate_item',
  permitted_actions: ['APPROVE'],
  ...over,
});

describe('OWNER-DIRECT-01 tanya alasan lalu berlakukan', () => {
  let pending: unknown[];
  let decisions: Array<{ url: string; body: unknown }>;
  let lists: string[];
  let refuse: boolean;
  let api: ReturnType<typeof bindAuthenticatedApiSession>;

  beforeEach(() => {
    pending = [];
    decisions = [];
    lists = [];
    refuse = false;
    api = bindAuthenticatedApiSession(session);
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith('/actions')) {
        decisions.push({ url, body: JSON.parse(init!.body as string) as unknown });
        return Promise.resolve(refuse ? respond(null, 409) : respond({}));
      }
      if (url.startsWith('/api/v1/approval-requests')) {
        lists.push(url);
        return Promise.resolve(respond(pending));
      }
      return Promise.resolve(respond({ id: 'saved' }));
    });
    render(
      <LocaleProvider>
        <QueryClientProvider client={new QueryClient()}>
          <OwnerDirect />
        </QueryClientProvider>
      </LocaleProvider>,
    );
  });
  afterEach(() => {
    cleanup();
    api.dispose();
    vi.restoreAllMocks();
  });

  const save = (method: 'POST' | 'GET' = 'POST') =>
    apiRequest('/api/v1/price-lists/1/items', {
      method,
      accessToken: 'owner-token',
      companyId: 'company',
      ...(method === 'POST' ? { body: {} } : {}),
    });

  it('asks for the reason after a change became a request, then applies it', async () => {
    pending = [item()];
    await save();
    expect(await screen.findByRole('dialog', { name: 'Berlakukan sekarang?' })).toBeVisible();
    expect(lists[0]).toContain('visibility=REQUESTED_BY_ME');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Berlakukan sekarang' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Tulis alasannya dulu.');
    expect(decisions).toEqual([]);
    await user.type(screen.getByLabelText('Alasan'), 'Harga pabrik naik');
    await user.click(screen.getByRole('button', { name: 'Berlakukan sekarang' }));
    expect(await screen.findByText('Sudah berlaku.')).toBeVisible();
    expect(decisions).toEqual([
      {
        url: '/api/v1/approval-requests/request-1/actions',
        body: { action: 'APPROVE', comment: 'Harga pabrik naik', expected_version: 1 },
      },
    ]);
    await user.click(screen.getByRole('button', { name: 'Tutup' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays silent for reads, for changes without a request and for requests of other people', async () => {
    await save('GET');
    expect(lists).toEqual([]);
    await save();
    pending = [item({ maker: { id: 'cashier' } }), item({ permitted_actions: [] })];
    await save();
    await waitFor(() => expect(lists).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves the request waiting on "Nanti saja" and explains a refusal', async () => {
    pending = [item()];
    await save();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nanti saja' }));
    expect(decisions).toEqual([]);
    // The same request is not asked again.
    await save();
    await waitFor(() => expect(lists).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();

    pending = [item({ id: 'request-2' })];
    refuse = true;
    await save();
    await user.type(await screen.findByLabelText('Alasan'), 'Coba');
    await user.click(screen.getByRole('button', { name: 'Berlakukan sekarang' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pengajuannya tetap ada di menu Persetujuan. Data sudah berubah.',
    );
  });
});
