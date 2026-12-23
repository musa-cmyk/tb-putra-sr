// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Splash } from '../app/components/splash';
import { LocaleProvider } from '../app/lib/i18n';
import { SPLASH_KEY } from '../app/lib/splash';

const session = vi.hoisted(() => ({ status: 'loading' }));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const view = () => (
  <LocaleProvider>
    <Splash />
  </LocaleProvider>
);
// In small steps, so that React handles each change before the next timer is due.
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 10)
    await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 10)));
}
const phase = () => screen.queryByTestId('splash')?.dataset.phase;

describe('SPLASH-01 opening screen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    session.status = 'loading';
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('plays in full, then opens and leaves the page', async () => {
    session.status = 'authenticated';
    render(view());
    await pass(2300);
    expect(phase()).toBe('closed');
    await pass(110);
    expect(phase()).toBe('opening');
    await pass(710);
    expect(phase()).toBeUndefined();
  });

  it('stays closed while the session is still being checked', async () => {
    const { rerender } = render(view());
    await pass(5000);
    expect(phase()).toBe('closed');
    session.status = 'anonymous';
    rerender(view());
    await pass(10);
    expect(phase()).toBe('opening');
  });

  it('never blocks the app when the session check hangs', async () => {
    render(view());
    await pass(8900);
    expect(phase()).toBeUndefined();
  });

  it.each(['keyDown', 'pointerDown'] as const)('%s opens it at once', async (event) => {
    render(view());
    await pass(300);
    fireEvent[event](window);
    await pass(10);
    expect(phase()).toBe('opening');
  });

  it('plays once per tab', async () => {
    session.status = 'authenticated';
    render(view());
    await pass(3100);
    expect(sessionStorage.getItem(SPLASH_KEY)).toBe('1');
    cleanup();
    render(view());
    await pass(1);
    expect(phase()).toBeUndefined();
  });
});
