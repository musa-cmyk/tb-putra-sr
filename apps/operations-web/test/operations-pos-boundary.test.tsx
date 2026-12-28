// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionProfile } from '../app/providers';
import type * as ApiModule from '../app/lib/api';
import { ApiError } from '../app/lib/api';
import Page from '../app/pos/page';
import { hasPosContext } from '../app/pos/operations-pos-workspace';
import { cartFixtureOption } from './helpers/pos-cart-fixture';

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
  usePathname: () => '/pos',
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
vi.mock('../app/lib/place-names', () => ({
  usePlaceNames: () => ({ branch: () => 'Toko Pusat', counter: () => undefined }),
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
function lookup(name: string) {
  return {
    data: {
      items: [
        {
          ...cartFixtureOption,
          company_id: id(4),
          branch_id: id(3),
          stock_location_id: id(7),
          product_name: name,
          reference_price: null,
          price_available: false,
          unavailable_reason: 'SYNTHETIC',
        },
      ],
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
  it('pergantian order_id membuang respons sesi lama dan resume memakai ID URL terbaru', async () => {
    state.profile = profile(['sales.order.read', 'sales.order.update']);
    state.orderId = id(20);
    let completeOld!: (value: ReturnType<typeof lookup>) => void;
    state.request.mockImplementationOnce(
      () =>
        new Promise((done) => {
          completeOld = done;
        }),
    );
    const view = render(<Page />);
    state.orderId = id(21);
    state.request.mockResolvedValueOnce(lookup('Barang konsep terbaru'));
    view.rerender(<Page />);
    expect(
      await screen.findByRole('heading', { name: 'Barang konsep terbaru' }),
    ).toBeInTheDocument();
    await act(() => Promise.resolve(completeOld(lookup('Barang konsep lama'))));
    expect(screen.queryByRole('heading', { name: 'Barang konsep lama' })).not.toBeInTheDocument();
    state.request.mockResolvedValueOnce({
      data: {
        id: id(21),
        document_no: 'DEMO-TERBARU',
        version_no: 1,
        items: [],
        subtotal: '0.00',
        discount_total: '0.00',
        tax_total: '0.00',
        fee_total: '0.00',
        rounding_adjustment: '0.00',
        grand_total: '0.00',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
    expect(await screen.findByTestId('draft-id')).toHaveTextContent(id(21));
    expect(state.request.mock.calls.map(([path]) => String(path))).toEqual([
      '/api/v1/pos/items?page_size=100&order_id=' + id(20),
      '/api/v1/pos/items?page_size=100&order_id=' + id(21),
      '/api/v1/sales-orders/' + id(21),
    ]);
  });
  it('hasil pencarian terbaru tidak ditimpa respons pencarian lama yang selesai belakangan', async () => {
    state.profile = profile();
    state.request.mockResolvedValueOnce(lookup('Barang awal'));
    render(<Page />);
    await screen.findByRole('heading', { name: 'Barang awal' });
    let completeOld!: (value: ReturnType<typeof lookup>) => void;
    state.request.mockImplementationOnce(
      () =>
        new Promise((done) => {
          completeOld = done;
        }),
    );
    fireEvent.change(screen.getByLabelText('Cari nama, SKU atau alias produk'), {
      target: { value: 'lama' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    state.request.mockResolvedValueOnce(lookup('Barang terbaru'));
    fireEvent.change(screen.getByLabelText('Cari nama, SKU atau alias produk'), {
      target: { value: 'baru' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    await screen.findByRole('heading', { name: 'Barang terbaru' });
    await act(() => Promise.resolve(completeOld(lookup('Barang lama'))));
    expect(screen.getByLabelText('Cari nama, SKU atau alias produk')).toHaveValue('baru');
    expect(screen.getByRole('heading', { name: 'Barang terbaru' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Barang lama' })).not.toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(3);
  });
  it('UUID resume yang salah tidak dipublikasikan sebagai histori sebelum validasi receipt', async () => {
    state.profile = profile(['sales.order.read', 'sales.order.update']);
    state.orderId = id(20);
    state.request.mockResolvedValueOnce(lookup('Barang awal'));
    render(<Page />);
    await screen.findByRole('heading', { name: 'Barang awal' });
    state.request.mockResolvedValueOnce({
      data: {
        id: id(21),
        document_no: 'DRAF-LAIN-SINTETIS',
        version_no: 1,
        items: [],
        subtotal: '0.00',
        discount_total: '0.00',
        tax_total: '0.00',
        fee_total: '0.00',
        rounding_adjustment: '0.00',
        grand_total: '0.00',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.queryByText('DRAF-LAIN-SINTETIS', { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(2);
  });
  it('respons pemuatan awal tidak menimpa pencarian pengguna yang sudah selesai', async () => {
    state.profile = profile();
    let completeInitial!: (value: ReturnType<typeof lookup>) => void;
    state.request.mockImplementationOnce(
      () =>
        new Promise((done) => {
          completeInitial = done;
        }),
    );
    render(<Page />);
    state.request.mockResolvedValueOnce(lookup('Hasil pencarian pengguna'));
    fireEvent.change(screen.getByLabelText('Cari nama, SKU atau alias produk'), {
      target: { value: 'pengguna' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    await screen.findByRole('heading', { name: 'Hasil pencarian pengguna' });
    await act(() => Promise.resolve(completeInitial(lookup('Hasil pemuatan awal'))));
    expect(screen.getByRole('heading', { name: 'Hasil pencarian pengguna' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Hasil pemuatan awal' })).not.toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(2);
  });
  it('kegagalan pencarian lama tidak menimpa hasil terbaru dan pengguna bisa mencari lagi', async () => {
    state.profile = profile();
    state.request.mockResolvedValueOnce(lookup('Barang awal'));
    render(<Page />);
    await screen.findByRole('heading', { name: 'Barang awal' });
    let failOld!: (error: Error) => void;
    state.request.mockImplementationOnce(
      () =>
        new Promise((_done, reject) => {
          failOld = reject;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    state.request.mockResolvedValueOnce(lookup('Hasil terbaru'));
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    await screen.findByRole('heading', { name: 'Hasil terbaru' });
    await act(() => Promise.resolve(failOld(Error('Permintaan lama gagal'))));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hasil terbaru' })).toBeInTheDocument();
    state.request.mockRejectedValueOnce(Error('Pencarian terkini gagal'));
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pencarian terkini gagal');
    state.request.mockResolvedValueOnce(lookup('Hasil pemulihan'));
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    expect(await screen.findByRole('heading', { name: 'Hasil pemulihan' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it.each([401, 403, 404])(
    'penolakan akses %i menutup data dan membatalkan respons sukses yang masih tertunda',
    async (status) => {
      state.profile = profile();
      state.request.mockResolvedValueOnce(lookup('Barang awal'));
      render(<Page />);
      await screen.findByRole('heading', { name: 'Barang awal' });
      let denyOld!: (error: Error) => void;
      state.request.mockImplementationOnce(
        () =>
          new Promise((_done, reject) => {
            denyOld = reject;
          }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
      let completeNew!: (value: ReturnType<typeof lookup>) => void;
      state.request.mockImplementationOnce(
        () =>
          new Promise((done) => {
            completeNew = done;
          }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
      await act(() =>
        Promise.resolve(
          denyOld(new ApiError('SCOPED_DENIAL', 'Akses tidak tersedia', undefined, status)),
        ),
      );
      expect(screen.getByRole('alert')).toHaveTextContent('Akses tidak tersedia');
      expect(screen.queryByRole('heading', { name: 'Barang awal' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Simpan konsep' })).not.toBeInTheDocument();
      await act(() => Promise.resolve(completeNew(lookup('Respons sukses tertunda'))));
      expect(
        screen.queryByRole('heading', { name: 'Respons sukses tertunda' }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Akses tidak tersedia');
      expect(state.request).toHaveBeenCalledTimes(3);
    },
  );
  it('barang yang ditampilkan pada pilihan setelah pencarian dapat ditambahkan tanpa memilih ulang', async () => {
    state.profile = profile();
    state.request.mockResolvedValueOnce(lookup('Barang awal'));
    render(<Page />);
    await screen.findByRole('heading', { name: 'Barang awal' });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    const next = lookup('Barang pengganti');
    next.data.items[0]!.option_id = id(44);
    next.data.items[0]!.sku_id = id(45);
    state.request.mockResolvedValueOnce(next);
    fireEvent.change(screen.getByLabelText('Cari nama, SKU atau alias produk'), {
      target: { value: 'pengganti' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cari barang' }));
    await screen.findByRole('heading', { name: 'Barang pengganti' });
    expect(screen.getByRole('combobox', { name: 'Barang dan satuan' })).toHaveValue(id(44));
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('1.0000');
    expect(screen.getByRole('row', { name: /Barang awal/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Barang pengganti/ })).toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(2);
  });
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
    expect(screen.queryByRole('heading', { name: 'Konsep penjualan' })).not.toBeInTheDocument();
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
    // The next/link mock drops aria-label, so the quick menu's "Kasir" would also match here.
    expect(
      within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
        name: 'Kasir',
      }),
    ).toHaveAttribute('href', '/pos');
    expect(await screen.findByText('Provider DEMO belum tersedia.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Simpan konsep' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Lihat konsep dan penjualan tersimpan' }),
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
    expect(await screen.findByRole('heading', { name: 'Konsep penjualan' })).toBeInTheDocument();
    expect(state.request).toHaveBeenCalledTimes(1);
    expect(state.request).toHaveBeenCalledWith(
      '/api/v1/pos/items?page_size=100',
      expect.objectContaining({
        companyId: id(4),
        posContext: { branch_id: id(3), warehouse_id: id(5), counter_id: id(6) },
      }),
    );
    expect(screen.getByRole('button', { name: 'Simpan konsep' })).toBeDisabled();
  });
  it('anonymous diarahkan login tanpa isi workspace', () => {
    state.status = 'anonymous';
    state.profile = profile();
    render(<Page />);
    expect(state.replace).toHaveBeenCalledWith('/login');
    expect(screen.queryByRole('heading', { name: 'Kasir' })).not.toBeInTheDocument();
  });

  it('POS-FAST-01 kasir dengan semua izin bayar cepat membuka Kasir cepat dan bisa pindah ke Mode lengkap', async () => {
    window.localStorage.removeItem('tbpsr-pos-mode-v1');
    state.profile = profile([
      'sales.order.create',
      'sales.order.read',
      'sales.order.update',
      'sales.order.confirm',
      'sales.order.post',
      'payment.receipt.create',
      'payment.receipt.post',
    ]);
    state.request.mockResolvedValue(lookup('Barang cepat'));
    render(<Page />);
    expect(await screen.findByLabelText('Cari atau scan barang (F2)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kasir cepat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('Barang cepat')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mode lengkap' }));
    expect(await screen.findByLabelText('Cari nama, SKU atau alias produk')).toBeInTheDocument();
    expect(window.localStorage.getItem('tbpsr-pos-mode-v1')).toBe('full');
  });

  it('POS-FAST-01 tanpa izin bayar cepat tidak menawarkan Kasir cepat', async () => {
    state.profile = profile();
    state.request.mockResolvedValue(lookup('Barang awal'));
    render(<Page />);
    await screen.findByRole('heading', { name: 'Barang awal' });
    expect(screen.queryByRole('button', { name: 'Kasir cepat' })).toBeNull();
  });
});
