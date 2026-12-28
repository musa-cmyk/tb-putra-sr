// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TopBar, storeClock } from '../app/components/top-bar';
import { LocaleProvider } from '../app/lib/i18n';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <LocaleProvider>{children}</LocaleProvider>
);

vi.mock('next/navigation', () => ({ usePathname: () => '/delivery' }));
afterEach(cleanup);

// UI-TOP-01: quick menu along the top and the store's day and time.
describe('UI-TOP-01 menu cepat dan jam toko', () => {
  it('shows only permitted quick links, with icons, and marks the open page', () => {
    render(
      <TopBar
        en={false}
        permissions={['sales.order.read', 'delivery.order.read', 'report.read']}
      />,
      { wrapper },
    );
    const bar = within(screen.getByRole('navigation', { name: 'Menu cepat' }));
    const links = bar.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/sales/orders',
      '/reports/sales',
      '/delivery',
    ]);
    expect(bar.getByRole('link', { name: 'Cepat: Pengiriman' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    for (const link of links) expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('UI-TOP-02 puts language and theme beside the clock, labelled, with short language codes', () => {
    render(<TopBar en={false} permissions={[]} />, { wrapper });
    const language = screen.getByRole('combobox', { name: 'Bahasa' });
    expect(
      within(language)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['ID', 'EN']);
    expect(screen.getByRole('switch', { name: 'Tema gelap' })).toBeInTheDocument();
    expect(language.closest('.language-switch')?.querySelector('svg.ui-icon')).not.toBeNull();
  });

  it('hides the report link without both permissions and the menu without any', () => {
    render(<TopBar en={false} permissions={['report.read']} />, { wrapper });
    expect(screen.queryByRole('navigation', { name: 'Menu cepat' })).not.toBeInTheDocument();
  });

  it('formats day, date and time in WIB whatever the device zone', () => {
    const clock = storeClock(new Date('2026-12-09T17:05:00Z'), false);
    expect(clock.day).toBe('Kamis, 10 Desember 2026');
    expect(clock.time).toBe('00:05 WIB');
    expect(storeClock(new Date('2026-12-09T05:41:00Z'), true).day).toBe(
      'Wednesday, 9 December 2026',
    );
  });
});
