// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider, LanguageSwitch } from '../app/lib/i18n';
import { ThemeInitializer, ThemeSwitch, themePreferenceKey } from '../app/lib/theme';
const view = () =>
  render(
    <LocaleProvider>
      <ThemeInitializer />
      <LanguageSwitch />
      <ThemeSwitch />
    </LocaleProvider>,
  );
describe('PRD-ADM-008/AC-GEN-035 preferensi tema aplikasi', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(() => cleanup());
  it('default terang dan pilihan berlabel tersimpan tanpa request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const user = userEvent.setup();
    view();
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
    await user.selectOptions(screen.getByLabelText('Tema'), 'dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(localStorage.getItem(themePreferenceKey)).toBe('dark');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('memulihkan gelap yang tersimpan', async () => {
    localStorage.setItem(themePreferenceKey, 'dark');
    view();
    await waitFor(() => expect(screen.getByLabelText('Tema')).toHaveValue('dark'));
  });
  it('nilai tersimpan tak dikenal kembali terang', async () => {
    localStorage.setItem(themePreferenceKey, 'unexpected');
    view();
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
  });
  it('gagal membaca preference tema kembali terang', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Data contoh storage read unavailable');
    });
    view();
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
  });
  it('pilihan tetap berlaku dalam tab ketika storage tidak tersedia', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Data contoh storage unavailable');
    });
    const user = userEvent.setup();
    view();
    await user.selectOptions(screen.getByLabelText('Tema'), 'dark');
    expect(screen.getByLabelText('Tema')).toHaveValue('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await user.selectOptions(screen.getByLabelText('Bahasa'), 'en-US');
    expect(screen.getByLabelText('Theme')).toHaveValue('dark');
    expect(document.documentElement.lang).toBe('en-US');
  });
  it('bahasa berubah tanpa mengubah tema atau key bahasa', async () => {
    const user = userEvent.setup();
    view();
    await user.selectOptions(screen.getByLabelText('Tema'), 'dark');
    await user.selectOptions(screen.getByLabelText('Bahasa'), 'en-US');
    expect(screen.getByLabelText('Theme')).toHaveValue('dark');
    expect(screen.getByRole('option', { name: 'Dark' })).toHaveAttribute('value', 'dark');
    expect(localStorage.getItem('tbpsr-locale')).toBe('en-US');
  });
  it('perubahan tab lain hanya mengikuti key tema', async () => {
    view();
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
    await act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: themePreferenceKey, newValue: 'dark' }),
      ),
    );
    expect(screen.getByLabelText('Tema')).toHaveValue('dark');
    await act(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: 'tbpsr-locale', newValue: 'en-US' })),
    );
    expect(screen.getByLabelText('Tema')).toHaveValue('dark');
  });
  it('unmount membersihkan listener preference', async () => {
    const current = view();
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'light'));
    current.unmount();
    await act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: themePreferenceKey, newValue: 'dark' }),
      ),
    );
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });
});
