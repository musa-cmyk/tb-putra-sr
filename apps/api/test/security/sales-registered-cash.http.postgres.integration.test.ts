import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesRegisteredCashFixture } from '../helpers/sales-registered-cash.fixture.js';
import { salesDeliveryHttp } from '../helpers/sales-delivery-http.fixture.js';
describe.skipIf(!process.env.LOCAL024_RUN)(
  'LOCAL025-P5 HTTP modul produksi pelanggan tunai',
  () => {
    let pg: Awaited<ReturnType<typeof local024Postgres>>,
      f: Awaited<ReturnType<typeof salesRegisteredCashFixture>>,
      http: Awaited<ReturnType<typeof salesDeliveryHttp>>;
    const checks: string[] = [];
    const create = () => f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
    beforeAll(async () => {
      pg = await local024Postgres();
      f = await salesRegisteredCashFixture(pg.database);
      await f.activatePrices();
      http = await salesDeliveryHttp(f);
    }, 60000);
    afterAll(async () => {
      try {
        if (process.env.LOCAL024_OUTPUT)
          await writeFile(
            join(process.env.LOCAL024_OUTPUT, 'sales-registered-cash-http-proof.json'),
            JSON.stringify({ result: checks.length === 5 ? 'PASS' : 'FAIL', checks }, null, 2),
          );
      } finally {
        await http?.app.close();
        await pg?.close();
      }
    });
    it('01 pencarian minimal, bounded, literal, tanpa master grant', async () => {
      const o = await create(),
        path = `/api/v1/sales-orders/${o.id}/customer-options`;
      const r = await http.app.inject({ url: path + '?q=Pelanggan', headers: http.headers() });
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const rows = r.json<{ data: Record<string, unknown>[] }>().data;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(25);
      for (const row of rows)
        expect(Object.keys(row).sort()).toEqual(['customer_no', 'id', 'name']);
      expect(
        (await http.app.inject({ url: path + '?q=%25_', headers: http.headers() })).json<{
          data: Record<string, unknown>;
          error: { code: string };
        }>().data,
      ).toEqual([]);
      for (const suffix of ['?q=a', '?q=' + 'x'.repeat(101), '?q=Pelanggan&include=contacts'])
        expect(
          (await http.app.inject({ url: path + suffix, headers: http.headers() })).statusCode,
        ).toBe(422);
      checks.push('HTTP_MINIMAL_NO_STORE_LITERAL_VALIDATED');
    });
    it('02 scope dan izin ditolak; query tanpa company/POS ditolak', async () => {
      const o = await create(),
        url = `/api/v1/sales-orders/${o.id}/customer-options?q=Pelanggan`,
        headers = http.headers();
      expect(
        (await http.app.inject({ url, headers: { ...headers, 'x-company-id': randomUUID() } }))
          .statusCode,
      ).toBe(403);
      expect(
        (await http.app.inject({ url, headers: { ...headers, 'x-warehouse-id': randomUUID() } }))
          .statusCode,
      ).toBe(401);
      const denied = await f.newManualActor([]);
      expect((await http.app.inject({ url, headers: http.headers(denied) })).statusCode).toBe(403);
      const missing = { ...headers };
      delete (missing as Record<string, string>)['x-counter-id'];
      expect((await http.app.inject({ url, headers: missing })).statusCode).toBe(422);
      checks.push('HTTP_DENIED_SCOPE_REQUIRED_CONTEXT');
    });
    it('03 PATCH customer kontrak lewat API, canonical GET dan confirm/replay', async () => {
      const o = await create(),
        url = `/api/v1/sales-orders/${o.id}`,
        key = randomUUID();
      const patch = await http.app.inject({
        method: 'PATCH',
        url,
        headers: { ...http.headers(), 'idempotency-key': key, 'if-match': '"v1"' },
        payload: { customer_id: f.customer.id },
      });
      expect(patch.statusCode).toBe(200);
      expect(
        patch.json<{ data: Record<string, unknown>; error: { code: string } }>().data,
      ).toMatchObject({ version_no: 2, grand_total: '10.00' });
      const get = await http.app.inject({ url, headers: http.headers() });
      expect(
        get.json<{ data: Record<string, unknown>; error: { code: string } }>().data,
      ).toMatchObject({
        customer_id: f.customer.id,
        customer_name: f.customer.name,
        version_no: 2,
      });
      const ck = randomUUID(),
        req = {
          method: 'POST' as const,
          url: url + '/confirm',
          headers: { ...http.headers(), 'idempotency-key': ck },
          payload: { expected_version: 2 },
        };
      const receipt = await http.app.inject(req);
      expect(receipt.statusCode).toBe(200);
      expect(
        receipt.json<{ data: Record<string, unknown>; error: { code: string } }>().data,
      ).toMatchObject({
        customer_id: f.customer.id,
        status: 'CONFIRMED',
        payment_status: 'NOT_STARTED',
      });
      expect(
        (await http.app.inject(req)).json<{
          data: Record<string, unknown>;
          error: { code: string };
        }>().data,
      ).toEqual(receipt.json<{ data: Record<string, unknown>; error: { code: string } }>().data);
      expect(
        (
          await http.app.inject({
            url: url + '/customer-options?q=Pelanggan',
            headers: http.headers(),
          })
        ).statusCode,
      ).toBe(409);
      checks.push('HTTP_CUSTOMER_PATCH_CANONICAL_CONFIRM_EXACT_REPLAY');
    });
    it('04 customer inaktif tidak dapat dikonfirmasi dan tanpa efek bisnis parsial', async () => {
      const o = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ customer_id: f.customer.id }),
        f.context,
      );
      await sql`UPDATE customers SET active=false,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      const r = await http.app.inject({
        method: 'POST',
        url: `/api/v1/sales-orders/${o.id}/confirm`,
        headers: { ...http.headers(), 'idempotency-key': randomUUID() },
        payload: { expected_version: 1 },
      });
      expect(r.statusCode).toBe(404);
      expect(
        (
          await sql`SELECT id FROM sales_order_confirmations WHERE sales_order_id=${o.id}`.execute(
            f.db,
          )
        ).rows,
      ).toHaveLength(0);
      const fallback = await http.app.inject({
        url: `/api/v1/sales-orders/${o.id}/customer-options?q=Pelanggan`,
        headers: http.headers(),
      });
      expect(fallback.statusCode).toBe(200);
      expect(
        fallback.json<{ data: Record<string, unknown>; error: { code: string } }>().data,
      ).not.toContainEqual(expect.objectContaining({ id: f.customer.id }));
      await sql`UPDATE customers SET active=true,version_no=version_no+1 WHERE id=${f.customer.id}`.execute(
        f.db,
      );
      checks.push('HTTP_INACTIVE_CUSTOMER_CLOSED_RESELECTION_AVAILABLE');
    });
    // CRD-01b: credit is now available, but only for a customer the Owner allowed credit (BR-05.05).
    it('05 CREDIT untuk pelanggan tanpa profil kredit ditolak (BR-05.05)', async () => {
      const o = await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({ customer_id: f.customer.id, settlement_intent: 'CREDIT' }),
        f.context,
      );
      const r = await http.app.inject({
        method: 'POST',
        url: `/api/v1/sales-orders/${o.id}/confirm`,
        headers: { ...http.headers(), 'idempotency-key': randomUUID() },
        payload: { expected_version: 1 },
      });
      expect(r.statusCode).toBe(422);
      expect(
        r.json<{ data: Record<string, unknown>; error: { code: string; rule_code?: string } }>()
          .error,
      ).toMatchObject({ code: 'BUSINESS_RULE_VIOLATION', rule_code: 'BR-05.05' });
      expect(
        (
          await sql<{
            status: string;
          }>`SELECT status FROM sales_orders WHERE id=${o.id}::uuid`.execute(f.db)
        ).rows[0]!.status,
      ).toBe('DRAFT');
      checks.push('HTTP_CREDIT_PROFILE_REQUIRED');
    });
  },
);
