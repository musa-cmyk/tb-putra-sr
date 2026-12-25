// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlaceNames } from '../app/lib/place-names';

const session = vi.hoisted(() => ({
  accessToken: 'token',
  profile: {
    user: { id: 'u1', username: 'kasir' },
    permissions: [] as string[],
    session: { id: 's1', context: { company_id: 'c1' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

describe('CASH-NAME-01 place names', () => {
  const paths: string[] = [];
  beforeEach(() => {
    paths.length = 0;
    session.profile.permissions = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const path = String(input);
      paths.push(path);
      const data = path.includes('/users')
        ? [
            { id: 'u1', username: 'kasir' },
            { id: 'u2', username: 'kasir2' },
          ]
        : {
            branches: [{ id: 'b1', name: 'Toko Pusat' }, null, { id: 'b2' }],
            counters: [{ id: 'k1', name: 'Kasir 1', branch_id: 'b1' }],
          };
      return Promise.resolve(
        new Response(JSON.stringify({ data, meta: { request_id: 'r' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('reads own places only and names the signed-in account without the user list', async () => {
    const { result } = renderHook(() => usePlaceNames(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.branch('b1')).toBe('Toko Pusat'));
    expect(result.current.counter('k1')).toBe('Kasir 1');
    expect(result.current.counters[0]?.branchId).toBe('b1');
    expect(result.current.branches).toHaveLength(1);
    expect(result.current.person('u1')).toBe('kasir');
    expect(result.current.person('u2')).toBeUndefined();
    expect(paths).toEqual(['/api/v1/me/contexts']);
  });

  it('adds other people only for an account that may read users', async () => {
    session.profile.permissions = ['admin.user.read'];
    const { result } = renderHook(() => usePlaceNames(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.person('u2')).toBe('kasir2'));
    expect(result.current.people.map((row) => row.name)).toEqual(['kasir', 'kasir2']);
  });

  it('sends nothing while the page is not enabled', () => {
    renderHook(() => usePlaceNames(false), { wrapper: Wrapper });
    expect(paths).toEqual([]);
  });
});
