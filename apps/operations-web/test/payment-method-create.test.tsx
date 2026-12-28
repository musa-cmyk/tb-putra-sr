// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentMethodCreate } from '../app/master/payment-methods/payment-method-create';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

// SETUP-02 (Owner decision 2026-11-19, DEMO-B3a): add payment methods from the menu.
const company = 'da000000-0000-4000-8000-0000000000a1';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-payment-method',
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
        <PaymentMethodCreate />
      </QueryClientProvider>
    </LocaleProvider>,
  );
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Kode'), 'trf-bca');
  await user.type(screen.getByLabelText('Nama yang tampil di kasir'), 'Transfer BCA');
  await user.selectOptions(screen.getByLabelText('Jenis'), 'BANK_TRANSFER');
}

describe('SETUP-02 tambah metode bayar', () => {
  beforeEach(() => {
    session.profile.permissions = ['master.payment_method.read', 'master.payment_method.create'];
    bindAuthenticatedApiSession(session as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('tidak tampil tanpa izin menambah', () => {
    session.profile.permissions = ['master.payment_method.read'];
    mount();
    expect(screen.queryByRole('form', { name: 'Tambah metode bayar' })).not.toBeInTheDocument();
  });

  it('mengirim kode huruf besar, nama, dan jenis dengan kunci idempotensi', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      calls.push({ url: String(input), init: init! });
      return Promise.resolve(
        json(201, {
          data: {
            id: 'da000000-0000-4000-8000-0000000000a4',
            code: 'TRF-BCA',
            name: 'Transfer BCA',
            method_type: 'BANK_TRANSFER',
            requires_reference: true,
            creates_receivable: false,
            active: true,
            version_no: 1,
          },
          meta: meta(),
        }),
      );
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('Tambah metode bayar'));
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Tambah' }));
    await waitFor(() => expect(screen.getByText(/Metode bayar ditambahkan/)).toBeVisible());
    const post = calls.find((c) => c.init.method === 'POST')!;
    expect(post.url).toContain('/api/v1/payment-methods');
    expect(JSON.parse(String(post.init.body))).toEqual({
      code: 'TRF-BCA',
      name: 'Transfer BCA',
      method_type: 'BANK_TRANSFER',
    });
    const headers = new Headers(post.init.headers);
    expect(headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers.get('x-company-id')).toBe(company);
  });

  it('memakai kunci yang sama saat mengulang hasil yang belum pasti, lalu menjelaskan kode ganda', async () => {
    const keys: string[] = [];
    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      keys.push(new Headers(init!.headers).get('idempotency-key')!);
      call += 1;
      return Promise.resolve(
        call === 1
          ? json(503, { error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'x' }, meta: meta() })
          : json(409, { error: { code: 'CONFLICT', message: 'x' }, meta: meta() }),
      );
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByText('Tambah metode bayar'));
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Tambah' }));
    await waitFor(() => expect(screen.getByText(/Hasilnya belum pasti/)).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Tambah' }));
    await waitFor(() => expect(screen.getByText(/Kode ini sudah dipakai/)).toBeVisible());
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
});
