// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '../app/login/page';
import { formatLocaleCurrency } from '../app/lib/i18n';
import { Providers } from '../app/providers';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

describe('AUTH-01 operations login', () => {
  beforeEach(() => {
    replace.mockReset();
    vi.restoreAllMocks();
    localStorage.clear();
  });
  afterEach(() => cleanup());

  it('is keyboard-labelled and reports validation without a request', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(
      <Providers>
        <LoginPage />
      </Providers>,
    );
    await user.click(screen.getByRole('button', { name: 'Masuk' }));
    expect(await screen.findByText('Username wajib diisi.')).toBeVisible();
    expect(screen.getByLabelText('Username')).toHaveFocus();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the access token in memory and advances to context selection', async () => {
    const user = userEvent.setup();
    const profile = {
      user: { id: 'u', username: 'owner', account_status: 'ACTIVE', mfa_enabled: false },
      permissions: [],
      roles: [],
      effective_scopes: [],
      session: {
        id: 's',
        version_no: 1,
        mfa_level: 'NONE',
        context: { company_id: 'c', branch_id: null, warehouse_id: null, counter_id: null },
      },
    };
    const responses = [
      new Response(
        JSON.stringify({
          data: { access_token: 'memory-only-token', expires_at: new Date().toISOString() },
          meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      new Response(
        JSON.stringify({
          data: profile,
          meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(responses.shift()!));
    render(
      <Providers>
        <QueryClientProvider client={new QueryClient()}>
          <LoginPage />
        </QueryClientProvider>
      </Providers>,
    );
    await user.type(screen.getByLabelText('Username'), 'owner');
    await user.type(screen.getByLabelText('Kata sandi'), 'valid-password');
    await user.click(screen.getByRole('button', { name: 'Masuk' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/select-context'));
    expect(replace).toHaveBeenCalledWith('/select-context');
    expect(localStorage.getItem('access_token')).toBeNull();
  });

  it('switches Indonesian and English while preserving canonical numeric semantics', async () => {
    const user = userEvent.setup();
    render(
      <Providers>
        <LoginPage />
      </Providers>,
    );
    await user.selectOptions(screen.getByLabelText('Bahasa'), 'en-US');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(document.documentElement.lang).toBe('en-US');
    expect(screen.getByLabelText('Password')).toBeVisible();
    expect(formatLocaleCurrency('id-ID', 1234).replace(/\s/g, '')).toBe('Rp1.234');
    expect(formatLocaleCurrency('en-US', 1234).replace(/\s/g, '')).toBe('IDR1,234');
  });
});
