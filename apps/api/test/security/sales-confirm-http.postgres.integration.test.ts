import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';
import { salesManualPriceFixture } from '../helpers/sales-manual-price.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P1 HTTP modul produksi', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesConfirmFixture>>,
    http: Awaited<ReturnType<typeof salesManualHttp>>;
  const checks: string[] = [];
  const send = (
    id: string,
    payload: unknown = { expected_version: 1 },
    headers: Record<string, string> = {},
  ) =>
    http.app.inject({
      method: 'POST',
      url: `/api/v1/sales-orders/${id}/confirm`,
      headers: { ...http.headers(), 'idempotency-key': randomUUID(), ...headers },
      payload: payload as object,
    });
  const counts = async () =>
    (
      await sql`SELECT (SELECT count(*) FROM sales_order_confirmations) receipts,(SELECT count(*) FROM audit_logs WHERE action LIKE 'sales.%') audits,(SELECT count(*) FROM outbox_events) events,(SELECT count(*) FROM idempotency_keys) keys`.execute(
        f.db,
      )
    ).rows;
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesConfirmFixture(pg.database);
    http = await salesManualHttp(f);
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-confirm-http-proof.json'),
          JSON.stringify({ result: checks.length === 7 ? 'PASS' : 'FAIL', checks }, null, 2),
        );
    } finally {
      await http?.app.close();
      await pg?.close();
    }
  });
  it('SAL-05 terdaftar produksi, HTTP 200 ETag no-store dan replay', async () => {
    const o = await f.order(),
      key = randomUUID(),
      r = await send(o.id, { expected_version: 1 }, { 'idempotency-key': key });
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"v2"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<Envelope>().data).toMatchObject({
      status: 'CONFIRMED',
      version_no: 2,
      payment_status: 'NOT_STARTED',
    });
    const before = await counts(),
      retry = await send(o.id, { expected_version: 1 }, { 'idempotency-key': key });
    expect(retry.json<Envelope>().data).toEqual(r.json<Envelope>().data);
    expect(await counts()).toEqual(before);
    expect(r.body).not.toMatch(/minimum_price|snapshot_json|price_list_id|average_cost/);
    checks.push('HTTP_200_PRODUCTION_ETAG_REPLAY_PRIVATE');
  });
  it('payload/header wajib dan nominal dari klien ditolak', async () => {
    const o = await f.order(),
      before = await counts();
    for (const payload of [
      {},
      { expected_version: 0 },
      { expected_version: 1, grand_total: '0.00' },
    ])
      expect((await send(o.id, payload)).statusCode).toBe(422);
    expect((await send(o.id, { expected_version: 1 }, { 'idempotency-key': '' })).statusCode).toBe(
      422,
    );
    expect(await counts()).toEqual(before);
    checks.push('HTTP_STRICT_INPUT_REQUIRED_KEY');
  });
  it('izin/tenant salah ditolak sebelum command', async () => {
    const o = await f.order(),
      before = await counts();
    const securityBefore = (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM audit_logs WHERE action='security.authorization.denied'`.execute(
        f.db,
      )
    ).rows[0]!.n;
    expect(
      (await send(o.id, { expected_version: 1 }, { 'x-company-id': randomUUID() })).statusCode,
    ).toBe(403);
    expect((await send(o.id, { expected_version: 1 }, http.headers(f.actor))).statusCode).toBe(403);
    expect(await counts()).toEqual(before);
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM audit_logs WHERE action='security.authorization.denied'`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe(String(Number(securityBefore) + 1));
    checks.push('HTTP_COMPANY_PERMISSION_DENIED');
  });
  it('versi stale dan kebijakan belum ditetapkan menolak tanpa efek', async () => {
    const o = await f.order(),
      before = await counts();
    const stale = await send(o.id, { expected_version: 2 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<Envelope>().error.code).toBe('VERSION_CONFLICT');
    const policy = await send(o.id, {
      expected_version: 1,
      reservation_policy: 'BELUM_DITETAPKAN',
    });
    expect(policy.statusCode).toBe(409);
    expect(policy.json<Envelope>().error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await counts()).toEqual(before);
    checks.push('HTTP_STALE_AND_UNKNOWN_POLICY_NO_EFFECT');
  });
  it('default runtime produksi menolak dengan aman', async () => {
    const o = await f.order(),
      closed = await salesManualHttp(f, false),
      before = await counts();
    try {
      const r = await closed.app.inject({
        method: 'POST',
        url: `/api/v1/sales-orders/${o.id}/confirm`,
        headers: { ...closed.headers(), 'idempotency-key': randomUUID() },
        payload: { expected_version: 1 },
      });
      expect(r.statusCode).toBe(409);
      expect(r.json<Envelope>().error.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect(await counts()).toEqual(before);
    } finally {
      await closed.app.close();
    }
    checks.push('HTTP_DEFAULT_RUNTIME_CLOSED');
  });
  it('harga manual yang sudah diterapkan tidak mendapat bypass confirm', async () => {
    const m = await salesManualPriceFixture(f.db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${m.company},${m.cashierRole},id,'ALLOW',${m.actor.userId} FROM permissions WHERE code='sales.order.confirm'`.execute(
      f.db,
    );
    const o = await m.writer.create(m.cashier, randomUUID(), m.draftInput(), m.context);
    const p = await m.manual.prepare(
      m.cashier,
      randomUUID(),
      {
        order_id: o.id,
        expected_order_version: 1,
        lines: o.items.map((l) => ({
          line_id: l.id,
          price_override: '9.50',
          line_discount_amount: '0.00',
          reason_code_id: m.manualReason,
          note: 'Uji confirm sintetis',
          attachment_ids: [],
        })),
        invoice_discount_amount: '0.00',
      },
      m.context,
    );
    const server = await salesManualHttp(m),
      before = await counts();
    try {
      const pending = await server.app.inject({
        method: 'POST',
        url: `/api/v1/sales-orders/${o.id}/confirm`,
        headers: { ...server.headers(), 'idempotency-key': randomUUID() },
        payload: { expected_version: 1 },
      });
      expect(pending.statusCode).toBe(409);
      expect(pending.json<Envelope>().error.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect(await counts()).toEqual(before);
      await m.manual.apply(m.cashier, randomUUID(), p.id);
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${m.company} AND role_id=${m.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.price.override')`.execute(
        f.db,
      );
      const appliedBefore = await counts();
      const r = await server.app.inject({
        method: 'POST',
        url: `/api/v1/sales-orders/${o.id}/confirm`,
        headers: { ...server.headers(), 'idempotency-key': randomUUID() },
        payload: { expected_version: 2 },
      });
      expect(r.statusCode).toBe(403);
      expect(r.json<Envelope>().error.code).toBe('FORBIDDEN');
      expect(await counts()).toEqual(appliedBefore);
    } finally {
      await server.app.close();
    }
    checks.push('HTTP_APPLIED_MANUAL_REQUIRES_CURRENT_OVERRIDE_AT_CONFIRM');
  }, 60000);
  it('read-back CONFIRMED setelah server API ditutup dan dibuat ulang', async () => {
    const o = await f.order();
    await send(o.id);
    await http.app.close();
    http = await salesManualHttp(f);
    const before = await counts(),
      read = await http.app.inject({
        method: 'GET',
        url: `/api/v1/sales-orders/${o.id}`,
        headers: http.headers(),
      });
    expect(read.statusCode).toBe(200);
    expect(read.json<Envelope>().data).toMatchObject({
      id: o.id,
      status: 'CONFIRMED',
      version_no: 2,
    });
    expect(await counts()).toEqual(before);
    checks.push('HTTP_SERVER_RECREATE_READ_PERSISTED_STATE');
  });
});
