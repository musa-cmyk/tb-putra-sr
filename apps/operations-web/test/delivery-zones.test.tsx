// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryZoneWorkspace } from '../app/master/delivery-zones/delivery-zone-workspace';
import { ConfirmWorkspace } from '../app/sales/confirm/workspace';

// ZONE-01 (Owner 2026-12-07, provisional): zone settings and the zone fee at the counter.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-zone',
  profile: {
    permissions: [] as string[],
    user: { id: 'e0000000-0000-4000-8000-000000000001' },
    session: {
      id: 'e0000000-0000-4000-8000-000000000002',
      version_no: 1,
      context: {
        company_id: 'e0000000-0000-4000-8000-000000000003',
        branch_id: 'e0000000-0000-4000-8000-000000000004',
        warehouse_id: 'e0000000-0000-4000-8000-000000000005',
        counter_id: 'e0000000-0000-4000-8000-000000000006',
      },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/lib/i18n', async (original) => ({
  ...(await original<object>()),
  useLocale: () => ({ locale: 'id-ID', setLocale: () => undefined, t: (k: string) => k }),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => children,
}));

const respond = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
const zone2 = {
  id: 'e0000000-0000-4000-8000-000000000020',
  name: 'Zona 2',
  areas: 'Desa Sambi, Desa Demangan',
  fee: '50000.00',
  active: true,
  version_no: 1,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ZONE-01 pengaturan zona ongkir', () => {
  it('Pemilik menambah zona dengan desa dan tarif; daftar menampilkan zona', async () => {
    session.profile.permissions = ['master.delivery_zone.read', 'master.delivery_zone.manage'];
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        init?.method === 'POST' ? respond({ ...zone2, name: 'Zona 3' }) : respond([zone2]),
      );
    render(<DeliveryZoneWorkspace />, { wrapper });
    expect(await screen.findByText('Zona 2')).toBeInTheDocument();
    expect(screen.getByText('Rp 50.000')).toBeInTheDocument();
    expect(screen.getByText('Desa Sambi, Desa Demangan')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Tambah zona'));
    const save = screen.getByRole('button', { name: 'Simpan zona' });
    fireEvent.change(screen.getByLabelText('Nama zona'), { target: { value: 'Zona 3' } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Tarif (Rp)'), { target: { value: '1a00000' } });
    fireEvent.change(screen.getByLabelText('Desa/kecamatan (pisahkan dengan koma)'), {
      target: { value: 'Kec. Nogosari' },
    });
    fireEvent.click(save);
    expect(await screen.findByText('Zona Zona 3 tersimpan.')).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      name: 'Zona 3',
      areas: 'Kec. Nogosari',
      fee: '100000',
      active: true,
    });
  });

  it('tanpa izin mengatur: hanya daftar, tanpa formulir', async () => {
    session.profile.permissions = ['master.delivery_zone.read'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond([zone2]));
    render(<DeliveryZoneWorkspace />, { wrapper });
    expect(await screen.findByText(/Zona 2/u)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Simpan zona' })).not.toBeInTheDocument();
  });
});

describe('ZONE-01 zona di kasir', () => {
  it('memilih zona mengisi ongkir dengan tarif zona dan ikut disimpan', async () => {
    session.profile.permissions = [
      'sales.order.read',
      'sales.order.update',
      'master.delivery_zone.read',
    ];
    const order = {
      id: 'e0000000-0000-4000-8000-000000000030',
      document_no: 'SO-1',
      status: 'DRAFT',
      version_no: 4,
      grand_total: '100.00',
      fee_total: '0.00',
      delivery_zone_id: null,
      customer_id: null,
      customer_name: null,
      fulfillment_type: 'DELIVERY',
      settlement_intent: 'CASH',
      approval: null,
      items: [],
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/delivery-zones')) return respond([zone2]);
      if (init?.method === 'PATCH') return respond({ ...order, version_no: 5 });
      return respond(order);
    });
    render(<ConfirmWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Kode pesanan'), { target: { value: order.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Muat pesanan' }));
    const select = await screen.findByLabelText('Zona ongkir');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Zona 2/u })).toBeInTheDocument(),
    );
    fireEvent.change(select, { target: { value: zone2.id } });
    expect(screen.getByLabelText('Ongkir (Rp, kosongkan bila gratis)')).toHaveValue('50000');
    fireEvent.click(screen.getByRole('button', { name: 'Hitung ulang konsep dan simpan pilihan' }));
    await waitFor(() => expect(fetch.mock.calls.some(([, i]) => i?.method === 'PATCH')).toBe(true));
    const patch = fetch.mock.calls.find(([, i]) => i?.method === 'PATCH')!;
    expect(JSON.parse(String(patch[1]!.body))).toMatchObject({
      fulfillment_type: 'DELIVERY',
      delivery_fee: '50000',
      delivery_zone_id: zone2.id,
    });
  });
});
