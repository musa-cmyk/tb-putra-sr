// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionProfile } from '../app/providers';
import type * as ApiModule from '../app/lib/api';
import Page from '../app/pos/page';
import { hasPosContext } from '../app/pos/operations-pos-workspace';

const state = vi.hoisted(() => ({
  profile: null as SessionProfile | null,
  status: 'authenticated',
  replace: vi.fn(),
  orderId: null as string | null,
  request: vi.fn(),
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({ ...state, accessToken: 'sintetis', logout: vi.fn() }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: state.replace }),
  useSearchParams: () => ({ get: () => state.orderId }),
}));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: state.request,
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
  }: {
    href: string | { pathname: string };
    children: React.ReactNode;
  }) => <a href={typeof href === 'string' ? href : href.pathname}>{children}</a>,
}));
vi.mock('../app/lib/i18n', () => ({
  useLocale: () => ({
    locale: 'id-ID',
    t: (key: string) => (key === 'pageForbidden' ? 'Halaman tidak diizinkan' : key),
  }),
  LanguageSwitch: () => <span>Bahasa</span>,
}));
vi.mock('../app/lib/theme', () => ({ ThemeSwitch: () => <span>Tema</span> }));
vi.mock('../app/master/customers/customer-i18n', () => ({
  useCustomerMessages: () => ({ title: 'Pelanggan' }),
}));
const id = (n: number) => '50000000-0000-4000-8000-' + String(n).padStart(12, '0');
function profile(permissions = ['sales.order.create', 'sales.order.read']): SessionProfile {
  return {
    user: { id: id(1), username: 'Contoh', account_status: 'ACTIVE', mfa_enabled: false },
    permissions,
    roles: [],
    effective_scopes: [{ scope_type: 'BRANCH', scope_id: id(3), effect: 'ALLOW' }],
    session: {
      id: id(2),
      version_no: 1,
      mfa_level: 'NONE',
      context: { company_id: id(4), branch_id: id(3), warehouse_id: id(5), counter_id: id(6) },
    },
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  state.profile = null;
  state.status = 'authenticated';
  state.replace.mockClear();
  state.orderId = null;
  state.request.mockReset();
});
describe('L024-LKP /pos: batas izin dan lookup kasir', () => {
  it('akun read-only tidak mendapat navigasi/editor kasir', () => {
    state.profile = profile(['sales.order.read']);
    render(<Page />);
    expect(screen.getByRole('alert')).toHaveTextContent('Halaman tidak diizinkan');
    expect(screen.queryByRole('link', { name: 'Kasir' })).not.toBeInTheDocument();
    expect(
      screen.queryByText('Pilihan barang untuk kasir belum tersedia', { exact: false }),
    ).not.toBeInTheDocument();
  });
  it('konteks tanpa counter menutup editor dan meminta pemilihan konteks', () => {
    state.profile = profile();
    state.profile.session.context.counter_id = null;
    render(<Page />);
    expect(screen.getByRole('link', { name: 'Pilih konteks kerja' })).toHaveAttribute(
      'href',
      '/select-context',
    );
    expect(screen.queryByRole('heading', { name: 'Draf penjualan' })).not.toBeInTheDocument();
  });
  it('DENY warehouse menang atas ALLOW branch/company', () => {
    state.profile = profile();
    state.profile.effective_scopes.push(
      { scope_type: 'COMPANY', scope_id: id(4), effect: 'ALLOW' },
      { scope_type: 'WAREHOUSE', scope_id: id(5), effect: 'DENY' },
    );
    expect(hasPosContext(state.profile)).toBe(false);
    render(<Page />);
    expect(screen.getByRole('link', { name: 'Pilih konteks kerja' })).toBeInTheDocument();
  });
  it('provider tertutup tidak membuka editor atau storage', async () => {
    const fetch = vi.fn(),
      storage = vi.spyOn(Storage.prototype, 'setItem');
    vi.stubGlobal('fetch', fetch);
    state.profile = profile();
    state.request.mockRejectedValueOnce(new Error('Provider DEMO belum tersedia.'));
    render(<Page />);
    expect(screen.getByRole('link', { name: 'Kasir' })).toHaveAttribute('href', '/pos');
    expect(await screen.findByText('Provider DEMO belum tersedia.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Simpan draf' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Lihat draf dan penjualan tersimpan' }),
    ).toHaveAttribute('href', '/sales/orders');
    expect(fetch).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    storage.mockRestore();
  });
  it('read+update tanpa create wajib order_id untuk resume', () => {
    state.profile = profile(['sales.order.read', 'sales.order.update']);
    render(<Page />);
    expect(screen.getByRole('alert')).toHaveTextContent('Halaman tidak diizinkan');
    expect(state.request).not.toHaveBeenCalled();
  });
  it('lookup sah terikat header sesi; editor tidak membuat write otomatis', async () => {
    state.profile = profile();
    state.request.mockResolvedValueOnce({
      data: {
        items: [],
        next_cursor: null,
        source_fingerprint: 'sintetis',
        data_as_of: '2026-10-14T00:00:00Z',
        context: {
          company_id: id(4),
          branch_id: id(3),
          warehouse_id: id(5),
          counter_id: id(6),
          actor_id: id(1),
          session_id: id(2),
          session_epoch: 1,
          stock_location_ids: [id(7)],
          projection_key: 'sintetis',
        },
      },
    });
    render(<Page />);
    expect(await screen.findByRole('heading', { name: 'Draf penjualan DEMO' })).toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(state.request).toHaveBeenCalledWith(
      '/api/v1/pos/items?page_size=100',
      expect.objectContaining({
        companyId: id(4),
        posContext: { branch_id: id(3), warehouse_id: id(5), counter_id: id(6) },
      }),
    );
    expect(screen.getByRole('button', { name: 'Simpan draf' })).toBeDisabled();
  });
  it('anonymous diarahkan login tanpa isi workspace', () => {
    state.status = 'anonymous';
    state.profile = profile();
    render(<Page />);
    expect(state.replace).toHaveBeenCalledWith('/login');
    expect(screen.queryByRole('heading', { name: 'Kasir' })).not.toBeInTheDocument();
  });
});
