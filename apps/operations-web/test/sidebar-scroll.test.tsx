// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SIDEBAR_SCROLL_KEY, useSidebarScroll } from '../app/components/app-header';

function Menu() {
  const ref = useSidebarScroll();
  return (
    <nav aria-label="menu" ref={ref}>
      <a href="/a">A</a>
    </nav>
  );
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

// UI-NAV-01: the side menu keeps its scroll position when the next page mounts it again.
describe('UI-NAV-01 posisi gulir menu samping', () => {
  it('remembers the scroll position and restores it on the next mount', () => {
    render(<Menu />);
    const nav = screen.getByRole('navigation', { name: 'menu' });
    nav.scrollTop = 420;
    fireEvent.scroll(nav);
    expect(window.sessionStorage.getItem(SIDEBAR_SCROLL_KEY)).toBe('420');
    cleanup();
    render(<Menu />);
    expect(screen.getByRole('navigation', { name: 'menu' }).scrollTop).toBe(420);
  });

  it('starts at the top when nothing was saved', () => {
    render(<Menu />);
    expect(screen.getByRole('navigation', { name: 'menu' }).scrollTop).toBe(0);
  });
});
