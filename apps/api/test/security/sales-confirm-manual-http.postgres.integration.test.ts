import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesConfirmManualFixture } from '../helpers/sales-confirm-manual.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };
describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P2 HTTP manual confirm produksi', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesConfirmManualFixture>>,
    http: Awaited<ReturnType<typeof salesManualHttp>>;
  const checks: string[] = [];
  const send = (id: string, payload: unknown = { expected_version: 2 }, key = randomUUID()) =>
    http.app.inject({
      method: 'POST',
      url: `/api/v1/sales-orders/${id}/confirm`,
      headers: { ...http.headers(), 'idempotency-key': key },
      payload: payload as object,
    });
  const counts = async () =>
    (
      await sql<{
        receipts: string;
        applications: string;
        approvals: string;
        audits: string;
        events: string;
        keys: string;
      }>`SELECT (SELECT count(*) FROM sales_order_confirmations) receipts,(SELECT count(*) FROM sales_manual_price_applications) applications,(SELECT count(*) FROM approval_actions) approvals,(SELECT count(*) FROM audit_logs) audits,(SELECT count(*) FROM outbox_events) events,(SELECT count(*) FROM idempotency_keys) keys`.execute(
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
          join(process.env.LOCAL024_OUTPUT, 'sales-confirm-manual-http-proof.json'),
          JSON.stringify({ result: checks.length === 4 ? 'PASS' : 'FAIL', checks }, null, 2),
        );
    } finally {
      await http?.app.close();
      await pg?.close();
    }
  });
  it('01 HTTP 200 manual, receipt aman, exact replay tanpa approval/application baru', async () => {
    const x = await f.applied(),
      key = randomUUID(),
      r = await send(x.order.id, { expected_version: 2 }, key);
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"v3"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<Envelope>().data).toMatchObject({
      status: 'CONFIRMED',
      version_no: 3,
      manual_price_applied: true,
      grand_total: '10.00',
    });
    expect(r.body).not.toMatch(
      /minimum_price|snapshot_json|price_list_id|allowance_amount|checker_ids/,
    );
    const before = await counts();
    expect((await send(x.order.id, { expected_version: 2 }, key)).json<Envelope>().data).toEqual(
      r.json<Envelope>().data,
    );
    expect(await counts()).toEqual(before);
    checks.push('HTTP_MANUAL_REGISTERED_SAFE_EXACT_REPLAY');
  });
  it('02 bawah minimum sudah APPROVED, confirm tidak merekam checker baru', async () => {
    const x = await f.applied({ price: '8.00' }),
      before = await counts(),
      r = await send(x.order.id);
    expect(r.statusCode).toBe(200);
    expect(r.json<Envelope>().data).toMatchObject({
      grand_total: '9.00',
      manual_price_applied: true,
    });
    const after = await counts();
    expect(after[0]).toMatchObject({
      applications: before[0]!.applications,
      approvals: before[0]!.approvals,
    });
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE id=${x.approvalId}::uuid`.execute(f.db)
      ).rows[0]!.status,
    ).toBe('APPROVED');
    checks.push('HTTP_BELOW_FLOOR_CANONICAL_APPROVAL_PRESERVED');
  });
  it('03 diskon baris/nota tersimpan dapat dikonfirmasi melalui HTTP', async () => {
    const x = await f.applied({
        qtys: ['1.0000', '1.0000', '1.0000'],
        lineDiscount: '0.03',
        invoice: '0.02',
      }),
      r = await send(x.order.id);
    expect(r.statusCode).toBe(200);
    expect(r.json<Envelope>().data).toMatchObject({
      grand_total: '31.00',
      manual_price_applied: true,
      status: 'CONFIRMED',
    });
    checks.push('HTTP_COMBINED_DISCOUNT_CONFIRMED');
  });
  it('04 body tidak dapat memalsukan approval, request PENDING tidak dilompati', async () => {
    const x = await f.applied({ price: '8.00', prepareOnly: true }),
      request = await f.manual.requestApproval(f.cashier, randomUUID(), x.proposal.id, f.requests),
      before = await counts();
    expect(
      (
        await send(x.order.id, {
          expected_version: 1,
          approval_request_id: request.id,
          manual_price_applied: true,
        })
      ).statusCode,
    ).toBe(422);
    const r = await send(x.order.id, { expected_version: 1 });
    expect(r.statusCode).toBe(409);
    expect(r.json<Envelope>().error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await counts()).toEqual(before);
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE id=${request.id}`.execute(f.db)
      ).rows[0]!.status,
    ).toBe('PENDING');
    checks.push('HTTP_PENDING_APPROVAL_NO_CLIENT_BYPASS');
  });
});
