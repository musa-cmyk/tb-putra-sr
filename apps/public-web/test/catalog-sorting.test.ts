// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import Products from '../app/produk/page';
import { catalog } from '../app/catalog-api';

vi.mock('../app/catalog-api', () => ({ catalog: vi.fn() }));
vi.mock('../app/catalog-components', () => ({
  PublicFrame: ({ children }: { children: ReactNode }) => createElement('main', null, children),
  ProductCard: () => null,
}));
vi.mock('next/link', () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href }, children),
}));
vi.mock('next/form', () => ({
  default: ({
    children,
    action,
    className,
    prefetch,
    replace,
  }: {
    children: ReactNode;
    action: string;
    className?: string;
    prefetch: boolean;
    replace: boolean;
  }) => {
    if (prefetch !== false || replace !== false)
      throw new Error('Unexpected form navigation policy');
    return createElement('form', { action, className, method: 'get' }, children);
  },
}));

const source = vi.mocked(catalog);
type Search = Record<string, string | string[] | undefined>;

beforeEach(() => {
  vi.resetAllMocks();
  source.mockImplementation((path) => {
    if (path.startsWith('products?'))
      return Promise.resolve({ data: [], meta: { next_cursor: 'halaman-berikutnya' } });
    if (path === 'categories')
      return Promise.resolve({ data: [{ code: 'BAHAN', name: 'Bahan bangunan' }], meta: {} });
    if (path === 'brands')
      return Promise.resolve({
        data: [{ code: 'CATKU', name: 'Catku', categories: [{ code: 'BAHAN', name: 'Bahan' }] }],
        meta: {},
      });
    throw new Error('Unexpected catalog call');
  });
});

describe('PUB-AC-015 / PRD 15.2 empty public catalog', () => {
  beforeEach(() => {
    source.mockResolvedValueOnce({ data: [], meta: {} });
  });

  it('katalog tanpa filter kosong tidak dianggap sebagai pencarian gagal', async () => {
    await show();
    expect(screen.getByRole('status', { name: 'Hasil katalog' }).textContent).toBe(
      'Belum ada produk yang ditampilkan. Silakan hubungi toko.',
    );
  });

  it.each([{ q: 'Semen' }, { category: 'BAHAN' }, { brand: 'CATKU' }])(
    'hasil filter %o kosong memberi arahan untuk mengubah pencarian',
    async (params) => {
      await show(params);
      expect(screen.getByRole('status', { name: 'Hasil katalog' }).textContent).toBe(
        'Tidak ada produk yang cocok. Coba kata pencarian, kategori, atau merek lain.',
      );
    },
  );

  it('urutan dan konteks cabang tidak dianggap sebagai filter produk', async () => {
    await show({ sort: '-name', branch: 'CAB-01' });
    expect(screen.getByRole('status', { name: 'Hasil katalog' }).textContent).toBe(
      'Belum ada produk yang ditampilkan. Silakan hubungi toko.',
    );
  });

  it('halaman lanjutan kosong tidak menyatakan seluruh katalog kosong', async () => {
    const form = await show({ q: 'Semen', cursor: 'halaman-lama' });
    expect(screen.getByRole('status', { name: 'Hasil katalog' }).textContent).toBe(
      'Tidak ada produk pada halaman ini. Gunakan pencarian untuk kembali ke halaman pertama.',
    );
    expect(new FormData(form).get('q')).toBe('Semen');
    expect(new FormData(form).has('cursor')).toBe(false);
  });
});
afterEach(cleanup);

async function show(params: Search = {}) {
  render(await Products({ searchParams: Promise.resolve(params) }));
  return screen.getByRole('button', { name: 'Cari' }).closest('form')!;
}
function productQuery() {
  const path = source.mock.calls.find(([path]) => path.startsWith('products?'))?.[0];
  expect(path).toBeDefined();
  return new URLSearchParams(path!.slice('products?'.length));
}

describe('PUB-FR-002 / PUB-API-002 / PUB-AC-015 urutan katalog', () => {
  it('menawarkan urutan bawaan dan kedua arah nama melalui formulir GET berlabel', async () => {
    const form = await show();
    expect(form.method).toBe('get');
    expect(form.getAttribute('action')).toBe('/produk');
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Urutkan' });
    expect(select.value).toBe('public_sort_order');
    expect(Array.from(select.options, (o) => [o.value, o.textContent])).toEqual([
      ['public_sort_order', 'Urutan bawaan toko'],
      ['name', 'Nama A–Z'],
      ['-name', 'Nama Z–A'],
    ]);
    expect(new FormData(form).get('sort')).toBe('public_sort_order');
  });

  it.each(['name', '-name'])('%s dipulihkan dari URL dan diteruskan ke API', async (sort) => {
    const form = await show({
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      branch: 'CAB-01',
      sort,
    });
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Urutkan' }).value).toBe(sort);
    expect(Object.fromEntries(productQuery())).toEqual({
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      branch: 'CAB-01',
      sort,
    });
    expect(Object.fromEntries(new FormData(form))).toEqual({
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      sort,
      branch: 'CAB-01',
    });
  });

  it('mengganti urutan memulai pagination baru sambil mempertahankan pencarian dan cabang', async () => {
    const form = await show({
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      branch: 'CAB-01',
      sort: '-name',
      cursor: 'cursor-lama',
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Urutkan' }), {
      target: { value: 'name' },
    });
    const submitted = Object.fromEntries(new FormData(form)) as Record<string, string>;
    expect(submitted).toEqual({
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      sort: 'name',
      branch: 'CAB-01',
    });
    expect(submitted).not.toHaveProperty('cursor');
    cleanup();
    source.mockClear();
    await show(submitted);
    expect(Object.fromEntries(productQuery())).toEqual(submitted);
  });

  it('tautan halaman berikutnya mempertahankan filter dan mengganti cursor tanpa duplikasi', async () => {
    await show({
      q: 'Pasir & batu',
      category: 'BAHAN',
      brand: 'CATKU',
      branch: 'CAB-01',
      sort: '-name',
      cursor: 'lama',
    });
    const link = screen.getByRole<HTMLAnchorElement>('link', { name: /Produk berikutnya/ });
    const query = new URL(link.href).searchParams;
    expect(Object.fromEntries(query)).toEqual({
      q: 'Pasir & batu',
      category: 'BAHAN',
      brand: 'CATKU',
      branch: 'CAB-01',
      sort: '-name',
      cursor: 'halaman-berikutnya',
    });
    expect(query.getAll('cursor')).toHaveLength(1);
  });

  it('array parameter dan company_id tidak diteruskan sebagai filter atau authority baru', async () => {
    const form = await show({ sort: ['name', '-name'], branch: ['A', 'B'], company_id: 'OTHER' });
    expect([...productQuery()]).toEqual([]);
    expect(new FormData(form).get('sort')).toBe('public_sort_order');
    expect(new FormData(form).has('branch')).toBe(false);
    expect(new FormData(form).has('company_id')).toBe(false);
  });

  it('penolakan API tidak diganti dengan hasil katalog parsial atau urutan lokal', async () => {
    source.mockRejectedValueOnce(new Error('PUBLIC_NOT_FOUND'));
    await expect(Products({ searchParams: Promise.resolve({ sort: 'invalid' }) })).rejects.toThrow(
      'PUBLIC_NOT_FOUND',
    );
    expect(screen.queryByRole('combobox', { name: 'Urutkan' })).toBeNull();
  });

  it('query kembali/maju memulihkan field dari URL tanpa mengganti Form, termasuk setelah input diubah', async () => {
    const original = {
      q: 'Semen',
      category: 'BAHAN',
      brand: 'CATKU',
      sort: 'name',
      branch: 'CAB-01',
    };
    const next = { q: 'Bata', category: 'BAHAN', brand: 'CATKU', sort: '-name', branch: 'CAB-01' };
    const view = render(await Products({ searchParams: Promise.resolve(original) }));
    const first = screen.getByRole('button', { name: 'Cari' }).closest('form')!;
    fireEvent.change(screen.getByRole('textbox', { name: 'Cari produk' }), {
      target: { value: 'Input belum dikirim' },
    });
    view.rerender(await Products({ searchParams: Promise.resolve(next) }));
    const second = screen.getByRole('button', { name: 'Cari' }).closest('form')!;
    expect(second).toBe(first);
    expect(Object.fromEntries(new FormData(second))).toEqual(next);
    view.rerender(await Products({ searchParams: Promise.resolve(original) }));
    const restored = screen.getByRole('button', { name: 'Cari' }).closest('form')!;
    expect(restored).toBe(first);
    expect(Object.fromEntries(new FormData(restored))).toEqual(original);
    expect(new FormData(restored).has('cursor')).toBe(false);
  });
});
