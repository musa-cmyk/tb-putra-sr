import type * as ApiModule from '../app/lib/api';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SalesRuntimeWorkspace,
  activationState,
  localToIso,
  type SalesRuntimeItem,
} from '../app/admin/sales-runtime/sales-runtime-workspace';

const state = vi.hoisted(() => ({
  session: {
    accessToken: 'token',
    profile: {
      user: { id: 'u-admin' },
      permissions: ['sales.runtime.configure'],
      session: { context: { company_id: 'c-1' } },
    },
  },
  request: vi.fn(),
}));
vi.mock('../app/providers', () => ({ useSession: () => state.session }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: state.request,
}));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: unknown }) => (
    <a href={typeof href === 'string' ? href : JSON.stringify(href)}>{children}</a>
  ),
}));

const item = (changes: Partial<SalesRuntimeItem> = {}): SalesRuntimeItem => ({
  id: 'a-1',
  company_id: 'c-1',
  mode: 'LIVE',
  calculation_profile: 'NO_TAX_ROUND_100',
  order_prefix: 'SO',
  invoice_prefix: 'INV',
  effective_from: '2026-11-20T01:00:00.000Z',
  reason: 'Mulai',
  active: false,
  version_no: 1,
  approval_request_id: null,
  deactivation_request_id: null,
  created_by: 'u-admin',
  live: false,
  pending_request: null,
  ...changes,
});
const mount = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SalesRuntimeWorkspace />
    </QueryClientProvider>,
  );
const serve = (rows: SalesRuntimeItem[]) =>
  state.request.mockImplementation((path: string, options?: { method?: string }) =>
    Promise.resolve(
      !options?.method || options.method === 'GET' ? { data: rows } : { data: { id: 'r-1' } },
    ),
  );
afterEach(() => {
  cleanup();
  state.request.mockReset();
  state.session.profile.permissions = ['sales.runtime.configure'];
});

describe('activationState / localToIso', () => {
  it('describes each state in plain words', () => {
    expect(activationState(item())).toBe('Konsep, belum diajukan');
    expect(
      activationState(
        item({ pending_request: { id: 'r', action_code: 'sales.runtime.activate' } }),
      ),
    ).toBe('Menunggu persetujuan untuk dinyalakan');
    expect(activationState(item({ active: true, approval_request_id: 'r', live: true }))).toBe(
      'Berlaku sekarang',
    );
    expect(activationState(item({ active: true, approval_request_id: 'r' }))).toBe(
      'Disetujui, belum mulai berlaku',
    );
    expect(activationState(item({ approval_request_id: 'r', deactivation_request_id: 'd' }))).toBe(
      'Sudah dimatikan (riwayat)',
    );
  });
  it('converts a local datetime input to an ISO instant', () => {
    expect(localToIso('2026-11-20T08:00')).toBe(new Date('2026-11-20T08:00').toISOString());
    expect(localToIso('2026-11-20')).toBeNull();
  });
});

describe('SalesRuntimeWorkspace (SIP-05)', () => {
  it('is closed without the configure permission and never queries', () => {
    state.session.profile.permissions = [];
    mount();
    expect(screen.getByText(/hanya untuk pengguna dengan izin/)).toBeInTheDocument();
    expect(state.request).not.toHaveBeenCalled();
  });

  it('shows the live activation and offers switching off with a reason and version', async () => {
    serve([item({ active: true, approval_request_id: 'r-0', live: true, version_no: 2 })]);
    mount();
    expect(await screen.findByText('Berlaku sekarang')).toBeInTheDocument();
    const status = screen.getByRole('region', { name: 'Status penjualan usaha' });
    expect(status).toHaveTextContent('Penjualan usaha menyala');
    expect(status).toHaveTextContent('faktur INV');
    fireEvent.click(screen.getByRole('button', { name: 'Ajukan matikan' }));
    const form = screen.getByRole('form', { name: 'Ajukan matikan' });
    const submit = within(form).getByRole('button', { name: 'Ajukan matikan' });
    expect(submit).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('Alasan pengajuan'), {
      target: { value: 'Tutup buku' },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(state.request).toHaveBeenCalledWith(
        '/api/v1/sales-runtime-activations/a-1/activation-requests',
        expect.objectContaining({
          method: 'POST',
          expectedVersion: 2,
          body: { target_active: false, reason: 'Tutup buku' },
        }),
      ),
    );
  });

  it('hides actions while a request is pending and links to it', async () => {
    serve([
      item({ id: 'a-2', pending_request: { id: 'r-9', action_code: 'sales.runtime.activate' } }),
      item({ id: 'a-3', order_prefix: 'PJ' }),
    ]);
    mount();
    expect(await screen.findByText('Lihat pengajuan')).toHaveAttribute('href', '/approvals/r-9');
    expect(screen.queryByRole('button', { name: /Ajukan/ })).not.toBeInTheDocument();
  });

  it('validates and creates a draft with the fixed profile', async () => {
    serve([]);
    mount();
    await screen.findByText('Belum ada aktivasi.');
    const save = screen.getByRole('button', { name: 'Simpan konsep' });
    fireEvent.change(screen.getByLabelText('Awalan nomor faktur'), { target: { value: 'so' } });
    expect(screen.getByText('Awalan pesanan dan faktur harus berbeda.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Awalan nomor faktur'), { target: { value: 'inv' } });
    fireEvent.change(screen.getByLabelText('Mulai berlaku'), {
      target: { value: '2099-01-01T08:00' },
    });
    fireEvent.change(screen.getByLabelText('Alasan'), { target: { value: 'Mulai toko' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await screen.findByText(/Konsep tersimpan/);
    const call = state.request.mock.calls.find(([, o]) => o?.method === 'POST')!;
    expect(call[0]).toBe('/api/v1/sales-runtime-activations');
    expect(call[1].body).toEqual({
      mode: 'LIVE',
      calculation_profile: 'NO_TAX_ROUND_100',
      order_prefix: 'SO',
      invoice_prefix: 'INV',
      effective_from: new Date('2099-01-01T08:00').toISOString(),
      reason: 'Mulai toko',
    });
  });

  it('refuses a start time in the past', async () => {
    serve([]);
    mount();
    await screen.findByText('Belum ada aktivasi.');
    fireEvent.change(screen.getByLabelText('Mulai berlaku'), {
      target: { value: '2000-01-01T08:00' },
    });
    fireEvent.change(screen.getByLabelText('Alasan'), { target: { value: 'x' } });
    expect(screen.getByText('Waktu mulai tidak boleh di masa lalu.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan konsep' })).toBeDisabled();
  });
});
