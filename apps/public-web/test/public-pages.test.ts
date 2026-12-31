// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { GoodsIndex, HeroHouses, ProductCard } from '../app/catalog-components';
import type { PublicProduct } from '../app/catalog-api';
import NotFoundPage from '../app/not-found';
import ProductNotFound from '../app/produk/[slug]/not-found';
import SiteNav from '../app/site-nav';

const { path } = vi.hoisted(() => ({ path: { now: '/' } }));
vi.mock('next/navigation', () => ({ usePathname: () => path.now, notFound: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('next/link', () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
    createElement('a', { href, ...rest }, children),
}));
beforeEach(() => (path.now = '/'));
afterEach(cleanup);

const product = (slug: string, category: string, photo = true): PublicProduct => ({
  slug,
  name: `Barang ${slug}`,
  description: null,
  category: { code: category, name: `Jenis ${category}` },
  brand: null,
  image_url: photo ? `https://toko.test/produk/${slug}/foto?v=1` : null,
  variants: [],
  price: { mode: 'CONTACT_FOR_PRICE' },
  availability: 'CONTACT_STORE',
  canonical_url: `https://toko.test/produk/${slug}`,
  inquiry_url: null,
  seo: { title: null, description: null },
});

describe('PUB-AC-015 navigasi dan kartu produk', () => {
  const items = [
    { label: 'Beranda', href: '/' },
    { label: 'Produk', href: '/produk' },
  ];
  it.each([
    ['/', 'Beranda', 'page'],
    ['/produk', 'Produk', 'page'],
    ['/produk/bata', 'Produk', 'true'],
  ])('di %s hanya %s yang ditandai aktif', (now, label, value) => {
    path.now = now;
    render(createElement(SiteNav, { items }));
    const current = screen.getAllByRole('link').filter((link) => link.hasAttribute('aria-current'));
    expect(current.map((link) => [link.textContent, link.getAttribute('aria-current')])).toEqual([
      [label, value],
    ]);
  });

  it('satu kartu memuat satu tautan bernama barang dan tanpa harga atau stok', () => {
    render(createElement(ProductCard, { product: product('bata', 'ATAP') }));
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Barang bata' }).getAttribute('href')).toBe(
      '/produk/bata',
    );
    expect(screen.getByRole('article').textContent).not.toMatch(/Rp|stok|\d/i);
  });
});

describe('PUB-FR-001/004 beranda', () => {
  const sources = (container: HTMLElement) =>
    [...container.querySelectorAll('img')].map((image) => image.getAttribute('src'));

  it('gambar depan memakai foto tiga jenis barang yang berbeda', () => {
    const { container } = render(
      createElement(HeroHouses, {
        products: [product('a', 'X'), product('b', 'X'), product('c', 'Y'), product('d', 'Z')],
      }),
    );
    expect(sources(container)).toEqual(['a', 'c', 'd'].map((slug) => `/produk/${slug}/foto?v=1`));
  });

  it('memakai logo selama foto belum cukup', () => {
    const { container } = render(
      createElement(HeroHouses, { products: [product('a', 'X'), product('b', 'Y', false)] }),
    );
    expect(sources(container)).toEqual(['/brand/logo-putra-sr-kecil.png']);
  });

  it('jenis barang tanpa merek tetap tampil dan merek membawa kedua saringan', () => {
    render(
      createElement(GoodsIndex, {
        categories: [
          { code: 'CAT', name: 'Cat' },
          { code: 'PAKU', name: 'Paku' },
        ],
        brands: [{ code: 'M&N', name: 'Merek', categories: [{ code: 'CAT', name: 'Cat' }] }],
      }),
    );
    expect(screen.getByRole('link', { name: 'Paku' }).getAttribute('href')).toBe(
      '/produk?category=PAKU',
    );
    expect(screen.getByRole('link', { name: 'Merek untuk Cat' }).getAttribute('href')).toBe(
      '/produk?category=CAT&brand=M%26N',
    );
  });
});

describe('PUB-AC-003 halaman tidak ditemukan', () => {
  it.each([
    [NotFoundPage, '/'],
    [ProductNotFound, '/produk'],
  ])('memberi jalan kembali tanpa menyebut data toko', (page, href) => {
    render(createElement(page));
    expect(screen.getByRole('heading', { level: 1, name: 'Halaman tidak ditemukan' })).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe(href);
    expect(screen.getByRole('main').textContent).not.toMatch(/Putra|company|product|sku|price/i);
  });
});
