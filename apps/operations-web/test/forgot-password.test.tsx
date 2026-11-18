// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ForgotPasswordPage from '../app/forgot-password/page';
import { Providers } from '../app/providers';

// PWD-02 (Owner decision 2026-11-18): forgot password with an emailed code.
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const meta = () => ({ request_id: crypto.randomUUID(), server_time: new Date().toISOString() });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (status: number, code: string) =>
  json(status, { error: { code, message: code }, meta: meta() });
const mount = () =>
  render(
    <Providers>
      <ForgotPasswordPage />
    </Providers>,
  );

describe('PWD-02 forgot password page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });
  afterEach(() => cleanup());

  it('sends a code, then saves the new password with that code', async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; key: string | null; body: unknown }> = [];
    const responses = [
      json(202, { data: { accepted: true, expires_in_seconds: 900 }, meta: meta() }),
      json(200, { data: { password_changed: true }, meta: meta() }),
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        key: headers.get('idempotency-key'),
        body: JSON.parse(String(init?.body)) as unknown,
      });
      return Promise.resolve(responses.shift()!);
    });
    mount();
    await user.type(screen.getByLabelText('Username atau email'), 'kasir@toko.test');
    await user.click(screen.getByRole('button', { name: 'Kirim kode' }));
    expect(await screen.findByText(/Kode berlaku 15 menit/)).toBeVisible();
    await user.type(screen.getByLabelText('Kode dari email (6 digit)'), '12a3456');
    expect(screen.getByLabelText('Kode dari email (6 digit)')).toHaveValue('123456');
    await user.type(screen.getByLabelText('Kata sandi baru'), 'Kata Sandi Baru 2026');
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Kata Sandi Baru 2026');
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));
    expect(await screen.findByText(/Kata sandi baru tersimpan/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Ke halaman masuk' })).toHaveAttribute(
      'href',
      '/login',
    );
    expect(calls[0]).toMatchObject({
      url: expect.stringContaining('/api/v1/auth/password/forgot'),
      body: { identifier: 'kasir@toko.test' },
    });
    expect(calls[1]).toMatchObject({
      url: expect.stringContaining('/api/v1/auth/password/reset'),
      body: { identifier: 'kasir@toko.test', code: '123456', new_password: 'Kata Sandi Baru 2026' },
    });
    expect(calls[0]!.key).toBeTruthy();
    expect(calls[1]!.key).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  it('explains a wrong code and an unconfigured mail server in plain words', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(503, 'DEPENDENCY_UNAVAILABLE'))
      .mockResolvedValueOnce(
        json(202, { data: { accepted: true, expires_in_seconds: 600 }, meta: meta() }),
      )
      .mockResolvedValueOnce(fail(401, 'AUTH_RESET_INVALID'));
    mount();
    await user.type(screen.getByLabelText('Username atau email'), 'kasir');
    await user.click(screen.getByRole('button', { name: 'Kirim kode' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('belum diaktifkan');
    await user.click(screen.getByRole('button', { name: 'Kirim kode' }));
    await screen.findByText(/Kode berlaku 10 menit/);
    await user.type(screen.getByLabelText('Kode dari email (6 digit)'), '000000');
    await user.type(screen.getByLabelText('Kata sandi baru'), 'Kata Sandi Baru 2026');
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Kata Sandi Baru 2027');
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('belum sama');
    await user.clear(screen.getByLabelText('Ulangi kata sandi baru'));
    await user.type(screen.getByLabelText('Ulangi kata sandi baru'), 'Kata Sandi Baru 2026');
    await user.click(screen.getByRole('button', { name: 'Simpan kata sandi baru' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Kode salah, sudah dipakai'),
    );
  });
});
