// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InventoryApiError,
  listStockBalances,
  listInventoryLedger,
} from '../app/inventory/inventory-api';
import { inventoryErrorMessage } from '../app/inventory/inventory-errors';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const company = '93000000-0000-4000-8000-000000000001';
const state = {
  accessToken: 'inventory-old',
  profile: { session: { context: { company_id: company } } },
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const envelope = (data: unknown) => ({
  data,
  meta: {
    request_id: 'fixture',
    server_time: '2026-10-06T00:00:00Z',
    data_as_of: '2026-10-06T00:00:01Z',
    freshness_status: 'CURRENT',
  },
});

describe('F2-A session transport and safe conflict classification', () => {
  let session: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    session = bindAuthenticatedApiSession(state);
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=fixture-csrf');
  });
  afterEach(() => {
    session.dispose();
    vi.restoreAllMocks();
  });

  it.each([listStockBalances, listInventoryLedger])(
    'renews an expired inventory read through the bound session and preserves company context',
    async (read) => {
      const requests: Array<{ url: string; headers: Headers }> = [];
      let attempts = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        const headers = new Headers(init?.headers);
        requests.push({ url, headers });
        let response: Response;
        if (url === '/api/v1/auth/refresh')
          response = json(envelope({ access_token: 'inventory-new' }));
        else if (url === '/api/v1/me') response = json(envelope(state.profile));
        else {
          attempts += 1;
          response =
            attempts === 1
              ? json({ error: { code: 'AUTH_ACCESS_TOKEN_EXPIRED', message: 'expired' } }, 401)
              : json(envelope([]));
        }
        return Promise.resolve(response);
      });
      const response = await read({ accessToken: state.accessToken, companyId: company });
      expect(response.items).toEqual([]);
      expect(response.dataAsOf).toBe('2026-10-06T00:00:01Z');
      expect(requests.at(-1)?.headers.get('Authorization')).toBe('Bearer inventory-new');
      expect(requests.at(-1)?.headers.get('X-Company-Id')).toBe(company);
      const refresh = requests.filter((r) => r.url === '/api/v1/auth/refresh');
      expect(refresh).toHaveLength(1);
      expect(refresh[0]!.headers.get('X-CSRF-Token')).toBe('fixture-csrf');
      expect(refresh[0]!.headers.has('Idempotency-Key')).toBe(true);
    },
  );

  it.each([
    ['VERSION_CONFLICT', 'stale', 'Versi berubah'],
    ['STATE_CONFLICT', 'No effective approval policy applies', 'Kebijakan approval belum tersedia'],
    ['STATE_CONFLICT', 'Transfer is not receivable', 'status atau konfigurasi'],
    ['STATE_CONFLICT', 'Approval subject adapter is unavailable', 'status atau konfigurasi'],
    ['INSUFFICIENT_STOCK', 'internal stock row', 'Stok tersedia tidak cukup'],
    ['VALIDATION_FAILED', 'unsafe database details', 'Periksa isian'],
    ['FORBIDDEN', 'internal role IDs', 'tidak diizinkan'],
    ['SCOPE_FORBIDDEN', 'internal tenant IDs', 'tidak diizinkan'],
    ['AUTH_SESSION_REVOKED', 'internal session ID', 'Sesi telah berakhir'],
    ['IDEMPOTENCY_CONFLICT', 'changed payload', 'data berbeda'],
  ])('maps %s without exposing unsafe server details', (code, detail, expected) => {
    const message = inventoryErrorMessage(
      new InventoryApiError(code, detail),
      'id-ID',
      'Tidak tersedia',
    );
    expect(message).toContain(expected);
    if (code !== 'VERSION_CONFLICT') expect(message).not.toContain('Versi berubah');
    expect(message).not.toContain(detail);
  });
  it('keeps unknown server failures redacted in both languages', () => {
    for (const locale of ['id-ID', 'en-US'])
      expect(
        inventoryErrorMessage(
          new InventoryApiError('INTERNAL_ERROR', 'private SQL'),
          locale,
          'Unavailable',
        ),
      ).toBe('Unavailable');
  });
  it('does not deliver an old-context inventory response after session replacement', async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const request = listStockBalances({ accessToken: state.accessToken, companyId: company });
    session.recovery.clear();
    finish(json(envelope([{ sku: 'must-not-leak' }])));
    await expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
  });
});
