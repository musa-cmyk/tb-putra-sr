import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesManualPriceFixture } from '../helpers/sales-manual-price.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';

type Envelope = {
  data: {
    id: string;
    status: string;
    approval: { status: string };
    approval_required: boolean;
    allowance_amount: string;
    reasons: unknown[];
    lines: { selling_price: string }[];
  };
};
describe.skipIf(!process.env.LOCAL024_RUN)('SB-01..06: HTTP nyata harga manual', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesManualPriceFixture>>,
    http: Awaited<ReturnType<typeof salesManualHttp>>;
  const checks: string[] = [];
  const order = () => f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
  const request = (
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    extra: Record<string, string> = {},
    actor: ActorContext = f.cashier,
  ) =>
    http.app.inject({
      method,
      url: '/api/v1' + url,
      headers: { ...http.headers(actor), ...extra },
      ...(body === undefined ? {} : { payload: body as object }),
    });
  const input = (row: Awaited<ReturnType<typeof order>>, price = '9.50') => ({
    lines: row.items.map((line) => ({
      line_id: line.id,
      price_override: price,
      line_discount_amount: '0.00',
      reason_code_id: f.manualReason,
      note: 'Catatan HTTP sintetis',
      attachment_ids: [],
    })),
    invoice_discount_amount: '0.00',
  });
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesManualPriceFixture(pg.database);
    http = await salesManualHttp(f);
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-manual-http-proof.json'),
          JSON.stringify(
            {
              checks,
              actualBusinessGrants: 0,
              fixtureOnlyPermissionSetup: true,
              progressPercent: 52.25,
            },
            null,
            2,
          ),
        );
    } finally {
      await http?.app.close();
      await pg?.close();
    }
  });
  it('modul produksi terhubung, konteks/alasan privat dibaca tanpa izin master', async () => {
    const row = await order(),
      response = await request('GET', `/sales-orders/${row.id}/manual-price-context`);
    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"v1"');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json<Envelope>().data.reasons).toContainEqual(
      expect.objectContaining({ id: f.manualReason, requires_note: true }),
    );
    expect(response.body).not.toMatch(
      /minimum_price|minimum_amount|allowance_amount|configurations/,
    );
    checks.push('HTTP_CONTEXT_PRIVATE_WITHOUT_MASTER');
  });
  it('preview, apply dan replay melewati guard HTTP serta menaikkan versi sekali', async () => {
    const row = await order(),
      prepKey = randomUUID(),
      payload = input(row),
      url = `/sales-orders/${row.id}/manual-price-proposals`;
    const preview = await request('POST', url, payload, {
      'idempotency-key': prepKey,
      'if-match': '"v1"',
    });
    expect(preview.statusCode).toBe(201);
    expect(preview.json<Envelope>().data.approval_required).toBe(false);
    expect(
      (
        await request('POST', url, payload, { 'idempotency-key': prepKey, 'if-match': '"v1"' })
      ).json<Envelope>().data,
    ).toEqual(preview.json<Envelope>().data);
    const applyUrl = `/sales-manual-price-proposals/${preview.json<Envelope>().data.id}/apply`,
      applyKey = randomUUID();
    const applied = await request(
      'POST',
      applyUrl,
      {},
      { 'idempotency-key': applyKey, 'if-match': '"v1"' },
    );
    expect(applied.statusCode).toBe(200);
    expect(applied.json<Envelope>().data).toMatchObject({
      version_no: 2,
      usable_for_sale: false,
      manual_price_applied: true,
    });
    expect(
      (
        await request('POST', applyUrl, {}, { 'idempotency-key': applyKey, 'if-match': '"v1"' })
      ).json<Envelope>().data,
    ).toEqual(applied.json<Envelope>().data);
    const context = await request('GET', `/sales-orders/${row.id}/manual-price-context`);
    expect(context.json<Envelope>().data.lines[0]!.selling_price).toBe('9.50');
    checks.push('HTTP_PREPARE_APPLY_REPLAY');
  });
  it('header versi/key wajib, input total/status/actor ditolak tanpa proposal baru', async () => {
    const row = await order(),
      url = `/sales-orders/${row.id}/manual-price-proposals`,
      payload = input(row);
    expect((await request('POST', url, payload)).statusCode).toBe(422);
    expect(
      (await request('POST', url, payload, { 'idempotency-key': randomUUID() })).statusCode,
    ).toBe(422);
    expect(
      (
        await request(
          'POST',
          url,
          { ...payload, approved: true, grand_total: '0.01' },
          { 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
        )
      ).statusCode,
    ).toBe(422);
    const count = (
      await sql<{
        n: string;
      }>`SELECT count(*)::text n FROM sales_manual_price_proposals WHERE sales_order_id=${row.id}`.execute(
        pg.database,
      )
    ).rows[0]!.n;
    expect(count).toBe('0');
    checks.push('HTTP_STRICT_HEADERS_BODY');
  });
  it('tanpa autentikasi, pengelola limit dan konteks palsu ditolak', async () => {
    const row = await order(),
      url = `/sales-orders/${row.id}/manual-price-context`;
    expect((await http.app.inject({ method: 'GET', url: '/api/v1' + url })).statusCode).toBe(401);
    expect((await request('GET', url, undefined, {}, f.actor)).statusCode).toBe(403);
    expect(
      (await request('GET', url, undefined, { 'x-company-id': randomUUID() })).statusCode,
    ).toBe(403);
    expect(
      (await request('GET', url, undefined, { 'x-warehouse-id': randomUUID() })).statusCode,
    ).toBe(401);
    checks.push('HTTP_AUTH_PERMISSION_CONTEXT');
  });
  it('proposal bawah minimum meminta F0-B dan tidak dapat diterapkan langsung', async () => {
    const row = await order(),
      p = await request(
        'POST',
        `/sales-orders/${row.id}/manual-price-proposals`,
        input(row, '8.00'),
        { 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
      );
    expect(p.statusCode).toBe(201);
    expect(p.json<Envelope>().data.approval_required).toBe(true);
    const base = `/sales-manual-price-proposals/${p.json<Envelope>().data.id}`;
    expect(
      (
        await request(
          'POST',
          base + '/apply',
          {},
          { 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
        )
      ).statusCode,
    ).toBe(409);
    const approval = await request(
      'POST',
      base + '/approval-requests',
      {},
      { 'idempotency-key': randomUUID(), 'if-match': '"v1"' },
    );
    expect(approval.statusCode).toBe(201);
    expect(approval.json<Envelope>().data.status).toBe('PENDING');
    const actionUrl = `/approval-requests/${approval.json<Envelope>().data.id}/actions`;
    const actionBody = {
      action: 'APPROVE',
      expected_version: 1,
      comment: 'Pemeriksaan HTTP sintetis',
    };
    expect(
      (await request('POST', actionUrl, actionBody, { 'idempotency-key': randomUUID() }))
        .statusCode,
    ).toBe(403);
    const accepted = await request(
      'POST',
      actionUrl,
      actionBody,
      { 'idempotency-key': randomUUID() },
      f.checker,
    );
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json<Envelope>().data.approval.status).toBe('APPROVED');
    const current = await request('GET', `/sales-orders/${row.id}/manual-price-context`);
    expect(current.json<Envelope>().data.lines[0]!.selling_price).toBe('8.00');
    checks.push('HTTP_BELOW_FLOOR_APPROVAL_REQUEST');
  });
  it('kasir tidak dapat membaca nominal konfigurasi; manager mempunyai akses scoped', async () => {
    expect((await request('GET', `/sales-manual-limits/${f.manualCap.id}`)).statusCode).toBe(403);
    const read = await request(
      'GET',
      `/sales-manual-limits/${f.manualCap.id}`,
      undefined,
      {},
      f.actor,
    );
    expect(read.statusCode).toBe(200);
    expect(read.json<Envelope>().data.allowance_amount).toBe('5.00');
    checks.push('HTTP_CONFIG_MANAGER_ONLY');
  });
  it('runtime default produksi tetap menolak command manual', async () => {
    const closed = await salesManualHttp(f, false);
    try {
      const row = await order();
      const response = await closed.app.inject({
        method: 'GET',
        url: `/api/v1/sales-orders/${row.id}/manual-price-context`,
        headers: closed.headers(),
      });
      expect(response.statusCode).toBe(409);
    } finally {
      await closed.app.close();
    }
    checks.push('HTTP_DEFAULT_RUNTIME_CLOSED');
  });
  it('rincian diskon baris dan invoice dibaca dari aplikasi yang sesuai versi draf', async () => {
    const row = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({
        items: [
          { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '1.0000' },
          { sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '2.0000' },
        ],
      }),
      f.context,
    );
    const payload = input(row, '9.80');
    payload.invoice_discount_amount = '0.03';
    for (const line of payload.lines) line.line_discount_amount = '0.10';
    const prepared = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      { ...payload, order_id: row.id, expected_order_version: 1 },
      f.context,
    );
    await f.manual.apply(f.cashier, randomUUID(), prepared.id);
    const response = await request('GET', `/sales-orders/${row.id}/manual-price-context`);
    expect(response.statusCode).toBe(200);
    expect(response.json<{ data: unknown }>().data).toMatchObject({
      version_no: 2,
      invoice_discount_amount: '0.03',
      lines: [
        { line_discount_amount: '0.10', selling_price: '9.80' },
        { line_discount_amount: '0.10', selling_price: '9.80' },
      ],
    });
    expect(response.body).not.toMatch(
      /minimum_price|minimum_amount|allowance_amount|configurations/,
    );
    checks.push('HTTP_EXACT_DISCOUNT_SPLIT_FROM_CURRENT_APPLICATION');
  });
  it('diskon tanpa bukti rincian tidak ditampilkan sebagai nol', async () => {
    const row = await order();
    await sql`UPDATE sales_order_items SET discount_amount='0.01' WHERE company_id=${f.company} AND sales_order_id=${row.id}`.execute(
      f.db,
    );
    const response = await request('GET', `/sales-orders/${row.id}/manual-price-context`);
    expect(response.statusCode).toBe(409);
    checks.push('HTTP_UNKNOWN_DISCOUNT_FAILS_CLOSED');
  });
  it('alasan lampiran wajib tetap menolak ketika klien tidak mempunyai bukti file', async () => {
    const row = await order(),
      reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by) VALUES(${reason},${f.company},'sales.price','HTTP_FILE_REQUIRED','Alasan berkas sintetis',true,true,${f.actor.userId})`.execute(
      f.db,
    );
    const payload = input(row);
    payload.lines[0]!.reason_code_id = reason;
    const response = await request(
      'POST',
      `/sales-orders/${row.id}/manual-price-proposals`,
      payload,
      { 'if-match': '"v1"', 'idempotency-key': randomUUID() },
    );
    expect(response.statusCode).toBe(422);
    expect(
      (
        await sql<{
          n: string;
        }>`SELECT count(*)::text n FROM sales_manual_price_proposals WHERE sales_order_id=${row.id}`.execute(
          f.db,
        )
      ).rows[0]!.n,
    ).toBe('0');
    checks.push('HTTP_ATTACHMENT_REQUIREMENT_NOT_BYPASSED');
  });
});
