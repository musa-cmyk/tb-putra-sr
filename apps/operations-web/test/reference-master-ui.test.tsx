// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { ReferenceMasterContent } from '../app/master/reference/reference-workspace';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '73000000-0000-4000-8000-000000000001';
const categoryId = '73000000-0000-4000-8000-000000000002';
const brandId = '73000000-0000-4000-8000-000000000003';
const unitId = '73000000-0000-4000-8000-000000000004';

const sessionState = vi.hoisted(() => ({
  accessToken: 'reference-token',
  profile: {
    permissions: [
      'master.category.read',
      'master.category.create',
      'master.category.update',
      'master.category.deactivate',
      'master.brand.read',
      'master.brand.create',
      'master.brand.update',
      'master.brand.deactivate',
      'master.unit.read',
      'master.unit.create',
      'master.unit.update',
      'master.unit.deactivate',
    ],
    session: { context: { company_id: '73000000-0000-4000-8000-000000000001' } },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

const common = {
  company_id: companyId,
  active: true,
  version_no: 1,
  created_at: '2026-09-20T00:00:00.000Z',
  created_by: categoryId,
  updated_at: '2026-09-20T00:00:00.000Z',
  updated_by: null,
  deleted_at: null,
};
const category = {
  ...common,
  id: categoryId,
  code: 'CAT',
  name: 'Kategori',
  parent_id: null,
  path_cache: null,
};
const brand = {
  ...common,
  id: brandId,
  code: 'BRAND',
  name: 'Merek',
  description: null,
};
const unit = {
  ...common,
  id: unitId,
  code: 'BOX',
  name: 'Box',
  dimension: 'COUNT',
  decimal_scale: 0,
};

function envelope(data: unknown) {
  return {
    data,
    meta: { request_id: crypto.randomUUID(), server_time: '2026-09-20T00:00:00.000Z' },
  };
}

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
}

function requestUrl(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : new URL(String(input), 'http://localhost').href;
}

function requestSnapshot(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request ? input : new Request(requestUrl(input), init);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit) {
  return input instanceof Request ? input.method : (init?.method ?? 'GET');
}

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

describe('F1-A.7 reference master UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const path = new URL(requestUrl(input)).pathname;
      const method = requestMethod(input, init);
      if (method === 'POST' || method === 'PATCH') {
        const response = path.includes('/units')
          ? unit
          : path.includes('/brands')
            ? brand
            : category;
        return json(envelope(response), method === 'POST' ? 201 : 200);
      }
      if (path.endsWith('/categories')) return json(envelope([category]));
      if (path.endsWith('/brands')) return json(envelope([brand]));
      if (path.endsWith('/units')) return json(envelope([unit]));
      return json({ error: { code: 'NOT_MOCKED', message: path } }, 500);
    });
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders only permission-backed reference tabs and normalizes category creation', async () => {
    const user = userEvent.setup();
    render(<ReferenceMasterContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('tab', { name: 'Kategori' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Merek' })).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Unit' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Tambah referensi' }));
    await user.type(screen.getByLabelText('Kode'), '  new-cat  ');
    await user.type(screen.getByLabelText('Nama'), '  Kategori   Baru  ');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              requestMethod(input, init) === 'POST' &&
              new URL(requestUrl(input)).pathname.endsWith('/categories'),
          ),
      ).toBe(true),
    );
    const call = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(
        ([input, init]) =>
          requestMethod(input, init) === 'POST' &&
          new URL(requestUrl(input)).pathname.endsWith('/categories'),
      );
    const request = call ? requestSnapshot(...call) : null;
    await expect(request?.clone().json()).resolves.toMatchObject({
      code: 'NEW-CAT',
      name: 'Kategori Baru',
    });
    expect(request?.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('uses optimistic concurrency for edit and lifecycle commands', async () => {
    const user = userEvent.setup();
    render(<ReferenceMasterContent />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Ubah referensi' }));
    const name = screen.getByLabelText('Nama');
    await user.clear(name);
    await user.type(name, 'Kategori Diperbarui');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input, init]) => requestMethod(input, init) === 'PATCH'),
      ).toBe(true),
    );
    const patchCall = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([input, init]) => requestMethod(input, init) === 'PATCH');
    const patchRequest = patchCall ? requestSnapshot(...patchCall) : null;
    expect(patchRequest ? patchRequest.headers.get('If-Match') : null).toBe('"v1"');

    await user.click(await screen.findByRole('button', { name: 'Nonaktifkan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              requestMethod(input, init) === 'POST' &&
              new URL(requestUrl(input)).pathname.endsWith('/deactivate'),
          ),
      ).toBe(true),
    );
  });

  it('routes Brand create, edit, and lifecycle commands through the canonical endpoints', async () => {
    const user = userEvent.setup();
    render(<ReferenceMasterContent />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('tab', { name: 'Merek' }));
    await user.click(await screen.findByRole('button', { name: 'Ubah referensi' }));
    const name = screen.getByLabelText('Nama');
    await user.clear(name);
    await user.type(name, 'Merek Baru');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              requestMethod(input, init) === 'PATCH' &&
              new URL(requestUrl(input)).pathname.includes('/brands/'),
          ),
      ).toBe(true),
    );
    await user.click(await screen.findByRole('button', { name: 'Nonaktifkan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input]) =>
              new URL(requestUrl(input)).pathname.includes('/brands/') &&
              new URL(requestUrl(input)).pathname.endsWith('/deactivate'),
          ),
      ).toBe(true),
    );
    await user.click(screen.getByRole('button', { name: 'Tambah referensi' }));
    await user.type(screen.getByLabelText('Kode'), 'br-new');
    await user.type(screen.getByLabelText('Nama'), 'Merek Baru');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              requestMethod(input, init) === 'POST' &&
              new URL(requestUrl(input)).pathname.endsWith('/brands'),
          ),
      ).toBe(true),
    );
  });

  it('accepts Unit decimal scale 4 and rejects values outside 0..4 in the browser', async () => {
    const user = userEvent.setup();
    render(<ReferenceMasterContent />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('tab', { name: 'Unit' }));
    await user.click(screen.getByRole('button', { name: 'Tambah referensi' }));
    const scale = screen.getByLabelText('Skala desimal');
    await user.clear(scale);
    await user.type(scale, '5');
    expect(scale).toBeInvalid();
    await user.clear(scale);
    await user.type(scale, '-1');
    expect(scale).toBeInvalid();
    await user.clear(scale);
    await user.type(scale, '4');
    expect(scale).toBeValid();
    await user.type(screen.getByLabelText('Kode'), 'crt');
    await user.type(screen.getByLabelText('Nama'), 'Crate');
    await user.type(screen.getByLabelText('Dimensi'), 'count');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input, init]) =>
              requestMethod(input, init) === 'POST' &&
              new URL(requestUrl(input)).pathname.endsWith('/units'),
          ),
      ).toBe(true),
    );
  });
});
