import type * as ApiModule from '../app/lib/api';
import type * as ShrinkModule from '../app/components/product-photo-shrink';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductPhoto, ProductPhotoEditor } from '../app/components/product-photo';
import { ApiError } from '../app/lib/api';
import { LocaleProvider } from '../app/lib/i18n';

// IMG-01 (Owner decision 2026-11-17): product photo upload, replace and remove.
const state = vi.hoisted(() => ({
  session: {
    accessToken: 'token',
    profile: { user: { id: 'u-1' }, permissions: [], session: { context: { company_id: 'c-1' } } },
  },
  request: vi.fn(),
  shrink: vi.fn(),
}));
vi.mock('../app/providers', () => ({ useSession: () => state.session }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: state.request,
}));
vi.mock('../app/components/product-photo-shrink', async (original) => ({
  ...(await original<typeof ShrinkModule>()),
  shrinkPhoto: state.shrink,
}));

const wrap = (node: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleProvider>{node}</LocaleProvider>
    </QueryClientProvider>,
  );
const product = (sha: string | null = null) => ({
  id: 'p-1',
  name: 'Semen Gresik 40 kg',
  version_no: 4,
  image_sha256: sha,
});
const choose = () => {
  const input = screen.getByLabelText('Pilih foto');
  fireEvent.change(input, {
    target: { files: [new File(['x'], 'foto.jpg', { type: 'image/jpeg' })] },
  });
};

beforeEach(() => {
  localStorage.clear();
  state.shrink.mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff]).buffer);
});
afterEach(() => {
  cleanup();
  state.request.mockReset();
  state.shrink.mockReset();
});

describe('IMG-01 product photo', () => {
  it('shows the first letter when there is no photo and never calls the server', () => {
    wrap(<ProductPhoto productId="p-1" sha256={null} name="Semen Gresik" />);
    expect(screen.getByRole('img', { name: 'Semen Gresik: Belum ada foto' })).toHaveTextContent(
      'S',
    );
    expect(state.request).not.toHaveBeenCalled();
  });

  it('loads the photo with the session and shows it', async () => {
    state.request.mockResolvedValue({ data: new Blob(['abc'], { type: 'image/png' }), meta: {} });
    wrap(<ProductPhoto productId="p-1" sha256={'a'.repeat(64)} name="Semen Gresik" />);
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Semen Gresik' }).tagName).toBe('IMG'),
    );
    const image = screen.getByRole('img', { name: 'Semen Gresik' });
    expect(image.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(state.request).toHaveBeenCalledWith('/api/v1/master/products/p-1/image', {
      accessToken: 'token',
      companyId: 'c-1',
      responseType: 'blob',
    });
  });

  it('uploads the shrunk photo with the product version and reuses the key on retry', async () => {
    const changed = vi.fn();
    state.request
      .mockRejectedValueOnce(new ApiError('DEPENDENCY_UNAVAILABLE', 'x', 'r', 503))
      .mockResolvedValueOnce({ data: {}, meta: {} });
    wrap(<ProductPhotoEditor product={product()} canEdit onChanged={changed} />);
    choose();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Hasil belum pasti/);
    fireEvent.click(screen.getByRole('button', { name: 'Pilih foto' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Foto tersimpan.');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(state.shrink).toHaveBeenCalledTimes(1);
    const [first, second] = state.request.mock.calls.map(([, options]) => options);
    expect(first).toMatchObject({ method: 'PUT', expectedVersion: 4, companyId: 'c-1' });
    expect(first.rawBody).toBeInstanceOf(ArrayBuffer);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('explains unreadable photos and stale versions in plain words', async () => {
    const { PhotoUnreadableError } = await import('../app/components/product-photo-shrink');
    state.shrink.mockRejectedValueOnce(new PhotoUnreadableError('unreadable'));
    wrap(<ProductPhotoEditor product={product()} canEdit onChanged={vi.fn()} />);
    choose();
    expect(await screen.findByRole('alert')).toHaveTextContent('Foto tidak bisa dibaca');
    state.request.mockRejectedValueOnce(new ApiError('VERSION_CONFLICT', 'x', 'r', 409));
    choose();
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('baru saja diubah orang lain'),
    );
  });

  it('removes after confirmation and hides controls without permission', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    state.request.mockResolvedValue({ data: {}, meta: {} });
    const view = wrap(
      <ProductPhotoEditor product={product('b'.repeat(64))} canEdit onChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hapus foto' }));
    expect(await screen.findByText('Foto dihapus.')).toBeInTheDocument();
    const remove = state.request.mock.calls.find(([, o]) => o?.method === 'DELETE')!;
    expect(remove[1]).toMatchObject({ expectedVersion: 4 });
    expect(remove[1].idempotencyKey).toEqual(expect.any(String));
    view.unmount();
    wrap(<ProductPhotoEditor product={product()} canEdit={false} onChanged={vi.fn()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
