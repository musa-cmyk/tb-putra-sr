import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';
type Envelope = {
  data: {
    id: string;
    version_no: number;
    settlement_intent: 'CASH' | 'CREDIT' | null;
    status: string;
    payment_status: string;
  };
};
describe.skipIf(!process.env.LOCAL024_RUN)('L025-CRD-01 HTTP produksi', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesConfirmManualFixture>>,
    http: Awaited<ReturnType<typeof salesManualHttp>>;
  const checks: string[] = [];
  const send = (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: object,
    headers: Record<string, string> = {},
  ) =>
    http.app.inject({
      method,
      url: '/api/v1' + path,
      headers: { ...http.headers(), 'idempotency-key': randomUUID(), ...headers },
      ...(body ? { payload: body } : {}),
    });
  const counts = async () =>
    (
      await sql`SELECT (SELECT count(*) FROM audit_logs WHERE action LIKE 'sales.%') audits,(SELECT count(*) FROM outbox_events) events,(SELECT count(*) FROM idempotency_keys) keys,(SELECT count(*) FROM sales_order_confirmations) receipts`.execute(
        f.db,
      )
    ).rows;
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesConfirmManualFixture(pg.database);
    http = await salesManualHttp(f);
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-settlement-intent-http-proof.json'),
          JSON.stringify({ result: checks.length === 3 ? 'PASS' : 'FAIL', checks }, null, 2),
        );
    } finally {
      await http?.app.close();
      await pg?.close();
    }
  });
  it('01 create/read NULL; payload confirm tidak memilih, PATCH CASH lalu confirm', async () => {
    const created = await send(
      'POST',
      '/sales-orders',
      f.draftInput({ settlement_intent: undefined }),
    );
    expect(created.statusCode).toBe(201);
    const o = created.json<Envelope>().data;
    expect(o.settlement_intent).toBeNull();
    expect(
      (await send('GET', '/sales-orders/' + o.id)).json<Envelope>().data.settlement_intent,
    ).toBeNull();
    const before = await counts();
    expect(
      (await send('POST', `/sales-orders/${o.id}/confirm`, { expected_version: 1 })).statusCode,
    ).toBe(422);
    expect(
      (
        await send('POST', `/sales-orders/${o.id}/confirm`, {
          expected_version: 1,
          settlement_intent: 'CASH',
        })
      ).statusCode,
    ).toBe(422);
    expect(await counts()).toEqual(before);
    const key = randomUUID(),
      patch = () =>
        send(
          'PATCH',
          '/sales-orders/' + o.id,
          { settlement_intent: 'CASH' },
          { 'if-match': '"v1"', 'idempotency-key': key },
        );
    const r = await patch();
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"v2"');
    expect(r.json<Envelope>().data.settlement_intent).toBe('CASH');
    expect((await patch()).json<Envelope>().data).toEqual(r.json<Envelope>().data);
    const result = await send('POST', `/sales-orders/${o.id}/confirm`, { expected_version: 2 });
    expect(result.statusCode).toBe(200);
    expect(result.json<Envelope>().data).toMatchObject({
      settlement_intent: 'CASH',
      payment_status: 'NOT_STARTED',
      status: 'CONFIRMED',
    });
    expect(result.body).not.toMatch(/snapshot_json|credit_limit|exposure_amount/);
    checks.push('HTTP_EXPLICIT_PERSISTED_CASH_NOT_CONFIRM_PAYLOAD');
  });
  it('02 CREDIT tersimpan, walk-in gagal dan tidak ada receipt/efek', async () => {
    const r = await send('POST', '/sales-orders', f.draftInput({ settlement_intent: 'CREDIT' }));
    expect(r.statusCode).toBe(201);
    const o = r.json<Envelope>().data;
    expect(o.settlement_intent).toBe('CREDIT');
    const before = await counts();
    expect(
      (await send('POST', `/sales-orders/${o.id}/confirm`, { expected_version: 1 })).statusCode,
    ).toBe(422);
    expect(await counts()).toEqual(before);
    checks.push('HTTP_CREDIT_CLOSED_NO_EFFECT');
  });
  it('03 PATCH If-Match, enum, scope dan DENY update tetap server-side', async () => {
    const o = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context),
      before = await counts();
    expect(
      (await send('PATCH', '/sales-orders/' + o.id, { settlement_intent: 'CREDIT' })).statusCode,
    ).toBe(422);
    expect(
      (
        await send(
          'PATCH',
          '/sales-orders/' + o.id,
          { settlement_intent: 'CREDIT' },
          { 'if-match': '"v2"' },
        )
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await send(
          'PATCH',
          '/sales-orders/' + o.id,
          { settlement_intent: 'DEPOSIT' },
          { 'if-match': '"v1"' },
        )
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await send(
          'PATCH',
          '/sales-orders/' + o.id,
          { settlement_intent: 'CREDIT' },
          { 'if-match': '"v1"', 'x-company-id': randomUUID() },
        )
      ).statusCode,
    ).toBe(403);
    expect(await counts()).toEqual(before);
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.update')`.execute(
      f.db,
    );
    try {
      expect(
        (
          await send(
            'PATCH',
            '/sales-orders/' + o.id,
            { settlement_intent: 'CREDIT' },
            { 'if-match': '"v1"' },
          )
        ).statusCode,
      ).toBe(403);
      expect(await counts()).toEqual(before);
    } finally {
      await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.update')`.execute(
        f.db,
      );
    }
    checks.push('HTTP_VERSION_ENUM_SCOPE_DENY_NO_EFFECT');
  });
});
