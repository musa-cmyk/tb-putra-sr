import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../app/lib/api';

describe('operations API idempotency transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reuses the same command key after an ambiguous failure and releases it after success', async () => {
    const seen: string[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.reject(new Error('connection reset'));
      })
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { id: 'first' },
              meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      })
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { id: 'second' },
              meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      });
    vi.stubGlobal('fetch', fetchMock);

    const command = () =>
      apiRequest<{ id: string }>('/api/v1/users', {
        method: 'POST',
        idempotent: true,
        body: { username: 'operator' },
      });
    await expect(command()).rejects.toThrow('connection reset');
    await expect(command()).resolves.toMatchObject({ data: { id: 'first' } });
    await expect(command()).resolves.toMatchObject({ data: { id: 'second' } });

    expect(seen[0]).toBeTruthy();
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).not.toBe(seen[1]);
  });

  it('does not carry an ambiguous command key across authenticated sessions', async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.reject(new Error('connection reset'));
      }),
    );
    const send = (accessToken: string) =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken,
        companyId: '10000000-0000-4000-8000-000000000001',
        idempotent: true,
        body: { username: 'operator' },
      });

    await expect(send('session-a')).rejects.toThrow('connection reset');
    await expect(send('session-b')).rejects.toThrow('connection reset');
    expect(seen[0]).toBeTruthy();
    expect(seen[1]).not.toBe(seen[0]);
  });
});
