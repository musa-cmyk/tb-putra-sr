// @vitest-environment jsdom
import { Component, createElement, type ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SearchSubmit from '../app/search-submit';
import PublicError from '../app/error';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function fixture() {
  const work: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const action = vi.fn(
    () => new Promise<void>((resolve, reject) => work.push({ resolve, reject })),
  );
  const form = createElement('form', { action }, createElement(SearchSubmit));
  return { work, action, form };
}

class FailureBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed
      ? createElement(PublicError, {
          error: new Error('PUBLIC_CATALOG_UNAVAILABLE'),
          retry: () => this.setState({ failed: false }),
        })
      : this.props.children;
  }
}

describe('PUB-AC-015 / PRD 15.2 pending formulir pencarian', () => {
  it('hook React nyata membatasi klik berulang selama pending dan pulih setelah selesai', async () => {
    const { form, action, work } = fixture();
    const user = userEvent.setup();
    render(form);
    const status = screen.getByRole('status', { name: 'Status pencarian' });
    expect(status.textContent).toBe('');
    expect(action).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cari' }));
    const pending = screen.getByRole<HTMLButtonElement>('button', { name: /Mencari/ });
    expect(pending.disabled).toBe(true);
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(status.textContent).toBe('Sedang mencari produk');
    await user.click(pending);
    expect(action).toHaveBeenCalledOnce();
    await act(() => Promise.resolve(work[0]!.resolve()));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cari' }).disabled).toBe(false);
    expect(status.textContent).toBe('');
    await user.click(screen.getByRole('button', { name: 'Cari' }));
    expect(action).toHaveBeenCalledTimes(2);
    await act(() => Promise.resolve(work[1]!.resolve()));
  });

  it('kegagalan keluar ke error UI dan retry eksplisit memasang form idle tanpa resend otomatis', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { form, action, work } = fixture();
    const user = userEvent.setup();
    render(createElement(FailureBoundary, null, form));
    await user.click(screen.getByRole('button', { name: 'Cari' }));
    await act(() => Promise.resolve(work[0]!.reject(new Error('SYNTHETIC_FAILURE'))));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('belum dapat dimuat'),
    );
    expect(action).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cari' }).disabled).toBe(false);
    expect(screen.getByRole('status', { name: 'Status pencarian' }).textContent).toBe('');
    expect(action).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Cari' }));
    expect(action).toHaveBeenCalledTimes(2);
    await act(() => Promise.resolve(work[1]!.resolve()));
  });
});
