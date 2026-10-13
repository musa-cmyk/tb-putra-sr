import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../app/lib/api';

afterEach(() => vi.unstubAllGlobals());
describe('CTL-04/06 transport bytes privat', () => {
  it('mengirim bytes asli dan header perusahaan tanpa JSON.stringify', async () => {
    const bytes = new Uint8Array([123, 125]).buffer;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: { id: 'demo' }, meta: {} }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    await apiRequest('/api/v1/attachments/demo/upload', {
      method: 'PUT',
      accessToken: 'fixture-only',
      companyId: 'demo-company',
      rawBody: bytes,
    });
    const request = fetchMock.mock.calls[0]![1]!;
    expect(request.body).toBe(bytes);
    expect(new Headers(request.headers).get('Content-Type')).toBe('application/octet-stream');
    expect(new Headers(request.headers).get('X-Company-Id')).toBe('demo-company');
    expect(request.credentials).toBe('include');
  });
  it('tidak menganggap galat otorisasi sebagai file unduhan', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Ditolak' } }), {
          status: 403,
        }),
      ),
    );
    await expect(
      apiRequest<Blob>('/api/v1/attachments/demo/content', { responseType: 'blob' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('mengunduh bytes CSV melalui transport sesi yang sama', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('"kolom"\r\n"nilai"', {
          status: 200,
          headers: { 'Content-Type': 'text/csv' },
        }),
      ),
    );
    const result = await apiRequest<Blob>('/api/v1/attachments/demo/content', {
      responseType: 'blob',
    });
    expect(await result.data.text()).toBe('"kolom"\r\n"nilai"');
  });
  it('menolak isi JSON dan bytes yang ambigu', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/attachments/demo/upload', { rawBody: new ArrayBuffer(1), body: {} }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
