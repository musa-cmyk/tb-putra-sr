import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MasterApiError,
  createReference,
  setReferenceActive,
  updateReference,
  type Brand,
  type Category,
  type ReferenceKind,
  type Unit,
} from '../app/master/master-api';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '73000000-0000-4000-8000-000000000001';
const referenceId = '73000000-0000-4000-8000-000000000002';
const state = {
  accessToken: 'synthetic-reference-token',
  profile: { session: { context: { company_id: companyId } } },
};
const context = { accessToken: state.accessToken, companyId };
const kinds = ['category', 'brand', 'unit'] as const;
const operations = ['create', 'update', 'activate', 'deactivate'] as const;

function bodyFor(kind: ReferenceKind, name = 'Synthetic reference') {
  const common = { code: 'REF', name };
  if (kind === 'category') return { ...common, parent_id: null };
  if (kind === 'brand') return { ...common, description: null };
  return { ...common, dimension: 'COUNT', decimal_scale: 0 };
}

function itemFor(kind: ReferenceKind): Category | Brand | Unit {
  const common = {
    id: referenceId,
    company_id: companyId,
    code: 'REF',
    name: 'Synthetic reference',
    active: true,
    version_no: 1,
    created_at: '2026-10-29T00:00:00.000Z',
    created_by: referenceId,
    updated_at: '2026-10-29T00:00:00.000Z',
    updated_by: null,
    deleted_at: null,
  };
  if (kind === 'category') return { ...common, parent_id: null, path_cache: null };
  if (kind === 'brand') return { ...common, description: null };
  return { ...common, dimension: 'COUNT', decimal_scale: 0 };
}

function invoke(kind: ReferenceKind, operation: (typeof operations)[number]) {
  if (operation === 'create') return createReference(context, kind, bodyFor(kind));
  if (operation === 'update') return updateReference(context, kind, itemFor(kind), bodyFor(kind));
  return setReferenceActive(context, kind, itemFor(kind), operation === 'activate');
}

function success(kind: ReferenceKind) {
  return new Response(
    JSON.stringify({
      data: itemFor(kind),
      meta: { request_id: referenceId, server_time: '2026-10-29T00:00:00.000Z' },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function capture(input: RequestInfo | URL, init?: RequestInit) {
  const request =
    input instanceof Request
      ? input
      : new Request(new URL(String(input), 'http://localhost'), init);
  return {
    key: request.headers.get('Idempotency-Key'),
    company: request.headers.get('X-Company-Id'),
    version: request.headers.get('If-Match'),
    method: request.method,
    path: new URL(request.url).pathname,
    body: (await request.clone().json()) as unknown,
  };
}

type Captured = Awaited<ReturnType<typeof capture>>;

describe('PRD-SYS-008 / AC-GEN-009/010 reference intent', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    binding = bindAuthenticatedApiSession(state);
  });
  afterEach(() => {
    binding.dispose();
    vi.restoreAllMocks();
  });

  it.each(kinds.flatMap((kind) => operations.map((operation) => ({ kind, operation }))))(
    'replays $kind $operation with the original key and body after unknown network result',
    async ({ kind, operation }) => {
      const seen: Captured[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        seen.push(await capture(input, init));
        if (seen.length === 1) throw new TypeError('synthetic connection lost');
        return success(kind);
      });
      await expect(invoke(kind, operation)).rejects.toThrow('synthetic connection lost');
      expect(seen).toHaveLength(1); // No automatic command retry.
      await expect(invoke(kind, operation)).resolves.toMatchObject({ id: referenceId });
      expect(seen).toHaveLength(2);
      expect(seen[0]?.key).toBeTruthy();
      expect(seen[1]?.key).toBe(seen[0]?.key);
      expect(seen[1]?.body).toEqual(seen[0]?.body);
      expect(seen[1]?.path).toBe(seen[0]?.path);
      expect(seen[1]?.method).toBe(operation === 'update' ? 'PATCH' : 'POST');
      expect(seen[1]?.company).toBe(companyId);
      if (operation !== 'create') {
        expect(seen[1]?.version).toBe('"v1"');
        expect(seen[1]?.body).toMatchObject({ expected_version: 1 });
      }
    },
  );

  it.each(kinds)(
    'keeps changed %s payload separate without losing the unresolved original intent',
    async (kind) => {
      const seen: Captured[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        seen.push(await capture(input, init));
        if (seen.length < 3) throw new TypeError('synthetic connection lost');
        return success(kind);
      });
      await expect(createReference(context, kind, bodyFor(kind))).rejects.toThrow();
      await expect(
        createReference(context, kind, bodyFor(kind, 'Different payload')),
      ).rejects.toThrow();
      await createReference(context, kind, bodyFor(kind));
      expect(seen[1]?.key).not.toBe(seen[0]?.key);
      expect(seen[2]?.key).toBe(seen[0]?.key);
      expect(seen[2]?.body).toEqual(seen[0]?.body);
    },
  );

  it('releases a successful intent so a later explicit submission gets a new key', async () => {
    const keys: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      keys.push((await capture(input, init)).key);
      return success('category');
    });
    await invoke('category', 'create');
    await invoke('category', 'create');
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('snapshots the wire payload before caller mutation and canonicalizes identical JSON retries', async () => {
    const seen: Captured[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seen.push(await capture(input, init));
      if (seen.length === 1) throw new TypeError('synthetic connection lost');
      return success('brand');
    });
    const body = { code: 'REF', name: 'Original', description: undefined };
    const first = createReference(context, 'brand', body);
    body.name = 'Changed after submit';
    await expect(first).rejects.toThrow('synthetic connection lost');
    await createReference(context, 'brand', { name: 'Original', code: 'REF' });
    expect(seen[0]?.body).toEqual({ code: 'REF', name: 'Original' });
    expect(seen[1]?.body).toEqual(seen[0]?.body);
    expect(seen[1]?.key).toBe(seen[0]?.key);
  });

  it('never carries an unresolved key across authenticated session boundaries', async () => {
    const keys: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      keys.push((await capture(input, init)).key);
      throw new TypeError('synthetic connection lost');
    });
    await expect(invoke('category', 'create')).rejects.toThrow();
    binding.dispose();
    binding = bindAuthenticatedApiSession(state);
    await expect(invoke('category', 'create')).rejects.toThrow();
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('preserves the structured master conflict error contract', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'VERSION_CONFLICT', message: 'stale' },
          meta: { request_id: referenceId },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(invoke('category', 'update')).rejects.toMatchObject({
      constructor: MasterApiError,
      code: 'VERSION_CONFLICT',
      requestId: referenceId,
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('fails closed before sending when no authenticated authority is bound', async () => {
    binding.dispose();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(invoke('category', 'create')).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not introduce an automatic token-refresh or command retry on 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'AUTH_ACCESS_TOKEN_EXPIRED', message: 'expired' },
          meta: { request_id: referenceId },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(invoke('category', 'create')).rejects.toMatchObject({
      code: 'AUTH_ACCESS_TOKEN_EXPIRED',
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
