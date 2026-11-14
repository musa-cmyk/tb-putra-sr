import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import { salesDeliveryHttp } from '../helpers/sales-delivery-http.fixture.js';
type Envelope = { data: Record<string, unknown>; error: { code: string } };
describe.skipIf(!process.env.LOCAL024_RUN)(
  'L025-RSV-01/02 HTTP produksi delivery dan cancel',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesReservationFixture>>,
      http: Awaited<ReturnType<typeof salesDeliveryHttp>>;
    const checks: string[] = [];
    const command = (
      url: string,
      payload: unknown,
      key = randomUUID(),
      headers: Record<string, string> = http.headers(),
    ) =>
      http.app.inject({
        method: 'POST',
        url,
        headers: { ...headers, 'idempotency-key': key },
        payload: payload as object,
      });
    const draft = () =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ fulfillment_type: 'DELIVERY' }),
        f.context,
      );
    const counts = async () =>
      (
        await sql`SELECT (SELECT count(*) FROM stock_reservations) reservations,(SELECT coalesce(sum(reserved_qty),0) FROM stock_balances) reserved,(SELECT count(*) FROM sales_order_confirmations) confirmations,(SELECT count(*) FROM sales_order_cancellations) cancellations,(SELECT count(*) FROM outbox_events) events,(SELECT count(*) FROM idempotency_keys) keys,(SELECT count(*) FROM inventory_ledger) ledger,(SELECT count(*) FROM audit_logs WHERE action LIKE 'sales.%') business_audits`.execute(
          f.db,
        )
      ).rows;
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesReservationFixture(pg.database);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='inventory.reservation.read' ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      http = await salesDeliveryHttp(f);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-delivery-http-proof.json'),
            JSON.stringify({ result: checks.length === 5 ? 'PASS' : 'FAIL', checks }, null, 2),
          );
      } finally {
        await http?.app.close();
        await pg?.close();
      }
    });
    it('01 config kosong fail closed dan kasir tidak dapat membuat konfigurasi', async () => {
      const x = await draft(),
        before = await counts();
      const r = await command(`/api/v1/sales-orders/${x.id}/confirm`, { expected_version: 1 });
      expect(r.statusCode).toBe(409);
      expect(r.json<Envelope>().error.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect(
        (await command('/api/v1/sales-reservation-policies', f.policyInput())).statusCode,
      ).toBe(403);
      expect(await counts()).toEqual(before);
      checks.push('HTTP_MISSING_POLICY_AND_CONFIGURE_DENIED_NO_EFFECT');
    });
    it('02 draft dan pengajuan konfigurasi lewat controller produksi; aktivasi independen', async () => {
      const key = randomUUID(),
        input = f.policyInput({ effective_from: new Date(Date.now() + 2000).toISOString() });
      const created = await command(
        '/api/v1/sales-reservation-policies',
        input,
        key,
        http.headers(f.actor),
      );
      expect(created.statusCode).toBe(201);
      const row = created.json<{ data: Record<string, unknown> & { id: string } }>().data;
      expect(row).toMatchObject({
        active: false,
        expiry_mode: 'MANUAL_RELEASE',
        expiry_seconds: null,
        version_no: 1,
      });
      expect(
        (
          await command('/api/v1/sales-reservation-policies', input, key, http.headers(f.actor))
        ).json<Envelope>().data,
      ).toEqual(row);
      const url = `/api/v1/sales-reservation-policies/${row.id}/activation-requests`;
      expect(
        (
          await command(
            url,
            { target_active: true, reason: 'Konfigurasi fixture' },
            randomUUID(),
            http.headers(f.actor),
          )
        ).statusCode,
      ).toBe(422);
      const proposed = await command(
        url,
        { target_active: true, reason: 'Konfigurasi fixture HTTP' },
        randomUUID(),
        { ...http.headers(f.actor), 'if-match': '"v1"' },
      );
      expect(proposed.statusCode).toBe(201);
      const req = proposed.json<Envelope>().data;
      await f.actions.record(f.checker, String(req.id), randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      });
      const wait = new Date(input.effective_from).getTime() - Date.now() + 25;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const read = await http.app.inject({
        url: `/api/v1/sales-reservation-policies/${row.id}`,
        headers: http.headers(f.actor),
      });
      expect(read.statusCode).toBe(200);
      expect(read.json<Envelope>().data).toMatchObject({ active: true, version_no: 2 });
      checks.push('HTTP_POLICY_CREATE_REPLAY_IFMATCH_CANONICAL_APPROVAL');
    }, 10000);
    it('03 confirm receipt/read/reservasi lalu cancel dan replay konsisten', async () => {
      const x = await draft(),
        key = randomUUID(),
        url = `/api/v1/sales-orders/${x.id}/confirm`;
      const r = await command(url, { expected_version: 1, reservation_policy: 'ON_CONFIRM' }, key);
      expect(r.statusCode).toBe(200);
      expect(r.headers.etag).toBe('"v2"');
      expect(r.headers['cache-control']).toBe('no-store');
      const receipt = r.json<Envelope>().data;
      expect(receipt).toMatchObject({
        status: 'CONFIRMED',
        version_no: 2,
        settlement_intent: 'CASH',
        payment_status: 'NOT_STARTED',
      });
      expect(receipt.reservation_ids).toHaveLength(1);
      const before = await counts();
      expect(
        (
          await command(url, { expected_version: 1, reservation_policy: 'ON_CONFIRM' }, key)
        ).json<Envelope>().data,
      ).toEqual(receipt);
      expect(await counts()).toEqual(before);
      const list = await http.app.inject({
        url: '/api/v1/stock-reservations?status=ACTIVE&q=' + x.document_no,
        headers: http.headers(f.actor),
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(
        (
          await http.app.inject({
            url: '/api/v1/stock-reservations?status=ACTIVE',
            headers: http.headers(),
          })
        ).statusCode,
      ).toBe(403);
      expect(list.json<{ data: unknown[] }>().data).toEqual([
        expect.objectContaining({
          source_type: 'SALES_ORDER',
          source_id: x.id,
          stock_transfer_id: null,
          expires_at: null,
        }),
      ]);
      const context = await http.app.inject({
        url: `/api/v1/sales-orders/${x.id}/cancellation-context`,
        headers: http.headers(),
      });
      expect(context.statusCode).toBe(200);
      expect(context.json<{ data: unknown[] }>().data).toContainEqual(
        expect.objectContaining({ id: f.cancelReason }),
      );
      const cancelUrl = `/api/v1/sales-orders/${x.id}/cancel`,
        body = {
          expected_version: 2,
          reason_code_id: f.cancelReason,
          note: 'Pembatalan HTTP sintetis',
        },
        cancelKey = randomUUID();
      const cancelled = await command(cancelUrl, body, cancelKey);
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.headers.etag).toBe('"v3"');
      expect(cancelled.json<Envelope>().data).toMatchObject({
        status: 'CANCELLED',
        released_reservation_ids: receipt.reservation_ids,
      });
      const after = await counts();
      expect((await command(cancelUrl, body, cancelKey)).json<Envelope>().data).toEqual(
        cancelled.json<Envelope>().data,
      );
      expect(await counts()).toEqual(after);
      const read = await http.app.inject({
        url: `/api/v1/sales-orders/${x.id}`,
        headers: http.headers(),
      });
      expect(read.json<Envelope>().data).toMatchObject({
        status: 'CANCELLED',
        version_no: 3,
      });
      expect(
        (
          await sql`SELECT payment_status FROM sales_orders WHERE company_id=${f.company} AND id=${x.id}`.execute(
            f.db,
          )
        ).rows[0],
      ).toMatchObject({ payment_status: 'NOT_STARTED' });
      expect(r.body + cancelled.body).not.toMatch(
        /minimum_price|snapshot_json|checker_ids|proposal_hash/,
      );
      checks.push('HTTP_CONFIRM_INVENTORY_CANCEL_READBACK_EXACT_REPLAY');
    });
    it('04 body/header asing dan stale cancel ditolak tanpa efek usaha', async () => {
      const x = await draft();
      expect(
        (await command(`/api/v1/sales-orders/${x.id}/confirm`, { expected_version: 1 })).statusCode,
      ).toBe(200);
      const url = `/api/v1/sales-orders/${x.id}/cancel`,
        body = { expected_version: 2, reason_code_id: f.cancelReason, note: 'Fixture negatif' },
        before = await counts();
      for (const [payload, headers, status] of [
        [{ ...body, reservation_ids: [randomUUID()] }, http.headers(), 422],
        [{ ...body, expected_version: 1 }, http.headers(), 409],
        [{ ...body, note: '' }, http.headers(), 422],
        [body, { ...http.headers(), 'x-company-id': randomUUID() }, 403],
      ] as const) {
        const r = await command(url, payload, randomUUID(), headers);
        expect(r.statusCode).toBe(status);
        expect(await counts()).toEqual(before);
      }
      checks.push('HTTP_CANCEL_STRICT_BODY_VERSION_REASON_COMPANY_NO_EFFECT');
    });
    it('05 pencabutan cancel dan anonymous menolak perintah', async () => {
      const x = await draft(),
        url = `/api/v1/sales-orders/${x.id}/cancel`,
        body = { expected_version: 1, reason_code_id: f.cancelReason, note: 'Fixture' },
        before = await counts();
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.cancel')`.execute(
        f.db,
      );
      try {
        expect((await command(url, body)).statusCode).toBe(403);
        expect((await http.app.inject({ method: 'POST', url, payload: body })).statusCode).toBe(
          401,
        );
        expect(await counts()).toEqual(before);
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${f.company} AND role_id=${f.cashierRole} AND permission_id=(SELECT id FROM permissions WHERE code='sales.order.cancel')`.execute(
          f.db,
        );
      }
      checks.push('HTTP_CANCEL_DENY_ANONYMOUS_NO_BUSINESS_EFFECT');
    });
  },
);
