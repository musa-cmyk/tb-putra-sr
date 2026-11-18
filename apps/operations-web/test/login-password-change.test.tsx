// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '../app/login/page';
import { Providers } from '../app/providers';

// DEMO-B1 (Owner decision 2026-11-18): first sign-in with a temporary password.
const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

const meta = () => ({ request_id: crypto.randomUUID(), server_time: new Date().toISOString() });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const required = () =>
  json(403, {
    error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Choose a new password' },
    meta: meta(),
  });
const profile = {
  user: { id: 'u', username: 'kasir-baru', account_status: 'ACTIVE', mfa_enabled: false },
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
const mount = () =>
  render(
    <Providers>
      <QueryClientProvider client={new QueryClient()}>
        <LoginPage />
      </QueryClientProvider>
    </Providers>,
  );
async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Username'), 'kasir-baru');
  await user.type(screen.getByLabelText('Kata sandi'), 'Sementara-2026');
  await user.click(screen.getByRole('button', { name: 'Masuk' }));
}

describe('DEMO-B1 required password change at sign-in', () => {
  beforeEach(() => {
    replace.mockReset();
    vi.restoreAllMocks();
    localStorage.clear();
  });
  afterEach(() => cleanup());

  it('asks for a new password, saves it, then signs in with it', async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const responses = [
      required(),
      json(200, { data: { password_changed: true, account_status: 'ACTIVE' }, meta: meta() }),
      json(200, {
        data: { access_token: 'memory-only', expires_at: new Date().toISOString() },
        meta: meta(),
      }),
      json(200, { data: profile, meta: meta() }),
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      calls.push({
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
      });
      return Promise.resolve(responses.shift()!);
    });
    mount();
    await signIn(user);
    expect(await screen.findByRole('heading', { name: 'Buat kata sandi baru' })).toBeVisible();
    await user.type(screen.getByLabelText('Kata sandi baru'), 'Pilihan Sendiri 2026');
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Pilihan Sendiri 2026');
    await user.click(screen.getByRole('button', { name: 'Simpan dan masuk' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/select-context'));
    expect(calls[1]).toMatchObject({
      url: expect.stringContaining('/api/v1/auth/password/change-required'),
      body: {
        username: 'kasir-baru',
        current_password: 'Sementara-2026',
        new_password: 'Pilihan Sendiri 2026',
      },
    });
    expect(calls[2]).toMatchObject({
      url: expect.stringContaining('/api/v1/auth/login'),
      body: { username: 'kasir-baru', password: 'Pilihan Sendiri 2026' },
    });
    expect(localStorage.length).toBe(0);
  });

  it('checks the two entries locally and explains an expired temporary password', async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(required())
      .mockResolvedValueOnce(
        json(401, {
          error: { code: 'AUTH_INVALID_CREDENTIALS', message: 'Invalid credentials' },
          meta: meta(),
        }),
      );
    mount();
    await signIn(user);
    await screen.findByRole('heading', { name: 'Buat kata sandi baru' });
    await user.type(screen.getByLabelText('Kata sandi baru'), 'Pilihan Sendiri 2026');
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Pilihan Sendiri 2025');
    await user.click(screen.getByRole('button', { name: 'Simpan dan masuk' }));
    expect(await screen.findByText('Kedua kata sandi baru belum sama.')).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await user.clear(screen.getByLabelText('Ulangi kata sandi baru'));
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Pilihan Sendiri 2026');
    await user.click(screen.getByRole('button', { name: 'Simpan dan masuk' }));
    expect(await screen.findByText(/sudah tidak berlaku/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Kembali' }));
    expect(screen.getByRole('heading', { name: 'Masuk' })).toBeVisible();
  });
});
