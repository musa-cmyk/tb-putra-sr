// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BankCreate } from '../app/master/banks/bank-create';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

// PAY-NC-01a (Owner decision 2026-11-22, NC-02): add bank accounts from the menu; only the last
// four digits are kept.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-bank',
  profile: {
    user: { id: 'da000000-0000-4000-8000-0000000000a2' },
    permissions: [] as string[],
    effective_scopes: [],
    session: {
      id: 'da000000-0000-4000-8000-0000000000a3',
      version_no: 1,
      context: {
        company_id: 'da000000-0000-4000-8000-0000000000a1',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const meta = () => ({ request_id: crypto.randomUUID(), server_time: new Date().toISOString() });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const mount = () =>
  render(
    <LocaleProvider>
      <QueryClientProvider client={new QueryClient()}>
        <BankCreate />
      </QueryClientProvider>
    </LocaleProvider>,
  );
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Kode'), 'bca-toko');
  await user.type(screen.getByLabelText('Nama bank'), 'BCA');
  await user.type(screen.getByLabelText('Atas nama'), 'TB Putra SR');
  await user.type(screen.getByLabelText('Nomor rekening'), '1234 5678 90');
}

describe('PAY-NC-01a tambah rekening bank', () => {
  beforeEach(() => {
    session.profile.permissions = ['master.bank.read', 'master.bank.create'];
    bindAuthenticatedApiSession(session as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('tidak tampil tanpa izin menambah', () => {
    session.profile.permissions = ['master.bank.read'];
    mount();
    expect(screen.queryByRole('form', { name: 'Tambah rekening bank' })).not.toBeInTheDocument();
  });

  it('mengirim rekening dan menampilkan hanya 4 angka terakhir', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      calls.push({ url: String(input), init: init! });
      return Promise.resolve(
        json(201, {
          data: {
            id: 'da000000-0000-4000-8000-0000000000a4',
            code: 'BCA-TOKO',
            name: 'BCA',
            account_name: 'TB Putra SR',
            account_no_masked: '•••• 7890',
            branch_id: null,
            active: true,
            version_no: 1,
          },
          meta: meta(),
        }),
      );
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('Tambah rekening bank'));
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Tambah' }));
    await waitFor(() => expect(screen.getByText(/Rekening •••• 7890 ditambahkan/)).toBeVisible());
    const post = calls.find((c) => c.init.method === 'POST')!;
    expect(post.url).toContain('/api/v1/banks');
    expect(JSON.parse(String(post.init.body))).toEqual({
      code: 'BCA-TOKO',
      name: 'BCA',
      account_name: 'TB Putra SR',
      account_no: '1234567890',
    });
    expect(new Headers(post.init.headers).get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    // The typed number is cleared from the form after saving.
    expect(screen.getByLabelText('Nomor rekening')).toHaveValue('');
  });

  it('menolak nomor yang bukan angka sebelum mengirim', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('Tambah rekening bank'));
    await user.type(screen.getByLabelText('Kode'), 'X');
    await user.type(screen.getByLabelText('Nama bank'), 'BCA');
    await user.type(screen.getByLabelText('Atas nama'), 'TB');
    await user.type(screen.getByLabelText('Nomor rekening'), '12ab');
    await user.click(screen.getByRole('button', { name: 'Tambah' }));
    await waitFor(() => expect(screen.getByText(/Periksa kode, nama bank/)).toBeVisible());
    expect(fetch).not.toHaveBeenCalled();
  });
});
