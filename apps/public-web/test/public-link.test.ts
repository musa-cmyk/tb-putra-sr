// @vitest-environment jsdom
import { createElement, Fragment, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import PublicLink from '../app/public-link';

const { pendingByHref } = vi.hoisted(() => ({ pendingByHref: new Map<string, boolean>() }));
vi.mock('next/link', async () => {
  const { createContext, createElement, useContext } = await import('react');
  const LinkContext = createContext<string | null>(null);
  return {
    default: ({
      href,
      children,
      className,
    }: {
      href: string;
      children: ReactNode;
      className?: string;
    }) =>
      createElement(
        LinkContext.Provider,
        { value: href },
        createElement('a', { href, className }, children),
      ),
    useLinkStatus: () => {
      const href = useContext(LinkContext);
      if (href === null) throw new Error('useLinkStatus must be inside Link');
      return { pending: pendingByHref.get(href) ?? false };
    },
  };
});
beforeEach(() => pendingByHref.clear());
afterEach(cleanup);

describe('PUB-AC-015 / PRD 15.2 loading navigasi publik', () => {
  it('mempertahankan tujuan dan label tautan, dengan ruang indikator kosong saat idle', () => {
    render(createElement(PublicLink, { href: '/produk', className: 'button' }, 'Produk'));
    const link = screen.getByRole('link', { name: 'Produk' });
    expect(link.getAttribute('href')).toBe('/produk');
    expect(link.className).toBe('button');
    expect(within(link).getByRole('status').className).toBe('public-link-status');
    expect(within(link).getByRole('status').textContent).toBe('');
  });

  it('mengumumkan loading hanya selama hook di dalam Link menyatakan pending', () => {
    const content = createElement(PublicLink, { href: '/produk' }, 'Produk');
    const view = render(content);
    pendingByHref.set('/produk', true);
    view.rerender(createElement(PublicLink, { href: '/produk' }, 'Produk'));
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Memuat halaman');
    expect(status.querySelector('[aria-hidden="true"]')?.textContent).toBe('…');
    pendingByHref.set('/produk', false);
    view.rerender(createElement(PublicLink, { href: '/produk' }, 'Produk'));
    expect(screen.getByRole('status').textContent).toBe('');
    expect(screen.getByRole('link', { name: 'Produk' })).toBeTruthy();
  });

  it('navigasi baru tidak mempertahankan indikator pada tautan sebelumnya', () => {
    const links = () =>
      createElement(
        Fragment,
        null,
        createElement(PublicLink, { href: '/produk' }, 'Produk'),
        createElement(PublicLink, { href: '/kontak' }, 'Kontak'),
      );
    pendingByHref.set('/produk', true);
    const view = render(links());
    pendingByHref.set('/produk', false);
    pendingByHref.set('/kontak', true);
    view.rerender(links());
    expect(
      within(screen.getByRole('link', { name: 'Produk' })).getByRole('status').textContent,
    ).toBe('');
    expect(
      within(screen.getByRole('link', { name: /Kontak/ })).getByRole('status').textContent,
    ).toContain('Memuat halaman');
  });
});
