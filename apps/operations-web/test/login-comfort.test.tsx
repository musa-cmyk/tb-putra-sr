// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '../app/login/page';
import { Providers } from '../app/providers';

// LOGIN-01 / LOGIN-02 (Owner request 2026-11-18): show-password eye and "Ingat saya".
const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));

const meta = () => ({ request_id: crypto.randomUUID(), server_time: new Date().toISOString() });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const profile = {
  user: { id: 'u', username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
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
function signInResponses(bodies: unknown[]) {
  vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    return Promise.resolve(
      bodies.length === 1 && init?.body
        ? json(200, {
            data: { access_token: 'memory-only', expires_at: new Date().toISOString() },
            meta: meta(),
          })
        : json(200, { data: profile, meta: meta() }),
    );
  });
}

describe('LOGIN-01/02 sign-in comfort', () => {
  beforeEach(() => {
    replace.mockReset();
    vi.restoreAllMocks();
    localStorage.clear();
  });
  afterEach(() => cleanup());

  it('shows and hides the typed password with an eye button', async () => {
    const user = userEvent.setup();
    mount();
    const password = screen.getByLabelText('Kata sandi');
    await user.type(password, 'Rahasia 2026');
    const eye = screen.getByRole('button', { name: 'Tampilkan kata sandi' });
    expect(password).toHaveAttribute('type', 'password');
    expect(eye).toHaveAttribute('aria-pressed', 'false');
    await user.click(eye);
    expect(password).toHaveAttribute('type', 'text');
    expect(eye).toHaveAttribute('aria-pressed', 'true');
    expect(password).toHaveValue('Rahasia 2026');
    await user.click(eye);
    expect(password).toHaveAttribute('type', 'password');
  });

  it('does not remember by default and asks for browser-only cookies', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    signInResponses(bodies);
    mount();
    expect(screen.getByLabelText('Ingat saya di perangkat ini')).not.toBeChecked();
    await user.type(screen.getByLabelText('Username'), 'kasir');
    await user.type(screen.getByLabelText('Kata sandi'), 'Rahasia 2026');
    await user.click(screen.getByRole('button', { name: 'Masuk' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/select-context'));
    expect(bodies[0]).toMatchObject({ username: 'kasir', remember_device: false });
    expect(localStorage.length).toBe(0);
  });

  it('remembers only the username when ticked and prefills it next time', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    signInResponses(bodies);
    const view = mount();
    await user.type(screen.getByLabelText('Username'), 'kasir');
    await user.type(screen.getByLabelText('Kata sandi'), 'Rahasia 2026');
    await user.click(screen.getByLabelText('Ingat saya di perangkat ini'));
    await user.click(screen.getByRole('button', { name: 'Masuk' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/select-context'));
    expect(bodies[0]).toMatchObject({ remember_device: true });
    expect(Object.values({ ...localStorage })).toEqual(['kasir']);
    expect(JSON.stringify({ ...localStorage })).not.toContain('Rahasia');
    view.unmount();
    mount();
    await waitFor(() => expect(screen.getByLabelText('Username')).toHaveValue('kasir'));
    expect(screen.getByLabelText('Ingat saya di perangkat ini')).toBeChecked();
    expect(screen.getByLabelText('Kata sandi')).toHaveValue('');
  });
});
