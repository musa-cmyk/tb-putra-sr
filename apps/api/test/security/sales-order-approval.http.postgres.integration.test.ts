import 'reflect-metadata';
import type { ActorContext } from '../../src/common/contracts.js';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { salesDeliveryHttp } from '../helpers/sales-delivery-http.fixture.js';

type Receipt = {
  id: string;
  status: string;
  version_no: number;
  approval_request_id: string;
  approval_attempt_id: string;
};
describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P7 HTTP produksi G2', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    http: Awaited<ReturnType<typeof salesDeliveryHttp>>;
  const checks: string[] = [];
  const post = (
    url: string,
    payload: Record<string, unknown>,
    key = randomUUID(),
    actor: ActorContext = f.cashier,
  ) =>
    http.app.inject({
      method: 'POST',
      url,
      payload,
      headers: { ...http.headers(actor), 'idempotency-key': key },
    });
  const prepare = async (delivery = false) => {
    const { order, proposal } = await f.prepareOrder(delivery);
    const r = await post(`/api/v1/sales-orders/${order.id}/confirm`, {
      expected_version: 1,
      manual_proposal_id: proposal.id,
    });
    expect(r.statusCode).toBe(200);
    return { order, proposal, receipt: r.json<{ data: Receipt }>().data };
  };
  type Pending = Awaited<ReturnType<typeof prepare>>;
  const act = (
    p: Pending,
    action: 'APPROVE' | 'RETURN' | 'REJECT' | 'CANCEL',
    key = randomUUID(),
    actor: ActorContext = f.checker,
    version = 1,
  ) =>
    post(
      `/api/v1/approval-requests/${p.receipt.approval_request_id}/actions`,
      {
        action,
        expected_version: version,
        ...(action === 'APPROVE' ? {} : { comment: 'Keputusan HTTP sintetis' }),
      },
      key,
      actor,
    );
  const body = (p: Pending, resolution = 'REVISE') => ({
    expected_version: 2,
    approval_request_id: p.receipt.approval_request_id,
    resolution,
    note: 'Pemulihan HTTP sintetis',
    ...(resolution === 'CANCEL' ? { reason_code_id: f.cancelReason } : {}),
  });
  const recover = (p: Pending, input = body(p), key = randomUUID()) =>
    post(`/api/v1/sales-orders/${p.order.id}/approval-recovery`, input, key);
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    http = await salesDeliveryHttp(f);
  }, 90000);
  afterAll(async () => {
    try {
      await writeFile(
        join(process.env.LOCAL024_OUTPUT!, 'sales-order-approval-http-proof.json'),
        JSON.stringify(
          {
            result:
              checks.length ===
              (process.env.LOCAL025_APPROVAL_TEST_MODE === 'quorum'
                ? 1
                : ['lineage', 'assignment'].includes(process.env.LOCAL025_APPROVAL_TEST_MODE ?? '')
                  ? 2
                  : 13)
                ? 'PASS'
                : 'FAIL',
            checks,
            canonicalLifecycle: true,
            productionModule: true,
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
  it('01 confirm/PENDING dan GET memakai kontrak produksi no-store', async () => {
    const p = await prepare(true),
      r = await http.app.inject({
        url: `/api/v1/sales-orders/${p.order.id}`,
        headers: http.headers(),
      });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      status: 'PENDING_APPROVAL',
      version_no: 2,
      approval_integration: 'LOCAL_DEMO',
      approval: { request_id: p.receipt.approval_request_id, status: 'PENDING' },
    });
    const detail = await http.app.inject({
      url: `/api/v1/approval-requests/${p.receipt.approval_request_id}`,
      headers: http.headers(f.checker),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      subject_type: 'sales.order_confirmation',
    });
    checks.push('HTTP_PENDING_READ_PROJECTION_NO_STORE_CHECKER_DETAIL');
  }, 15000);
  it('02 RETURN, PATCH RETURNED dan confirm kembali melalui HTTP', async () => {
    const p = await prepare();
    expect((await act(p, 'RETURN')).statusCode).toBe(201);
    const patch = await http.app.inject({
      method: 'PATCH',
      url: `/api/v1/sales-orders/${p.order.id}`,
      headers: { ...http.headers(), 'idempotency-key': randomUUID(), 'if-match': '"v3"' },
      payload: { fulfillment_type: 'PICKUP' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      status: 'RETURNED',
      version_no: 4,
    });
    expect(
      (await post(`/api/v1/sales-orders/${p.order.id}/confirm`, { expected_version: 4 }))
        .statusCode,
    ).toBe(200);
    checks.push('HTTP_RETURN_EDIT_RECONFIRM_DEC002');
  }, 15000);
  it('03 REJECTED -> REVISE dan replay/key conflict', async () => {
    const p = await prepare();
    expect((await act(p, 'REJECT')).statusCode).toBe(201);
    const key = randomUUID(),
      input = body(p),
      r = await recover(p, input, key);
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"v3"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      status: 'RETURNED',
      version_no: 3,
    });
    expect((await recover(p, input, key)).json()).toMatchObject({
      data: r.json<{ data: unknown }>().data,
    });
    expect((await recover(p, { ...input, note: 'Berbeda' }, key)).statusCode).toBe(409);
    checks.push('HTTP_G2_REVISE_REPLAY_CONFLICT_HEADERS');
  }, 15000);
  it('04 CANCEL request canonical -> CANCEL order dengan alasan, tanpa stok/uang', async () => {
    const p = await prepare(true);
    expect((await act(p, 'CANCEL')).statusCode).toBe(201);
    const r = await recover(p, body(p, 'CANCEL'));
    expect(r.statusCode).toBe(200);
    expect(r.json<{ data: Record<string, unknown> }>().data).toMatchObject({ status: 'CANCELLED' });
    expect(
      (
        await sql`SELECT id FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(0);
    checks.push('HTTP_TERMINAL_CANCEL_ORDER_CANCEL_REASON_NO_RESERVATION');
  }, 15000);
  it('05 body/context/izin/scope salah gagal sebelum perubahan', async () => {
    const p = await prepare(),
      url = `/api/v1/sales-orders/${p.order.id}/approval-recovery`;
    expect((await act(p, 'REJECT')).statusCode).toBe(201);
    for (const input of [
      { ...body(p), note: ' ' },
      { ...body(p), resolution: 'CANCEL' },
      { ...body(p), status: 'DRAFT' },
    ])
      expect((await post(url, input)).statusCode).toBe(422);
    const headers = http.headers();
    delete (headers as Record<string, string>)['x-counter-id'];
    expect(
      (
        await http.app.inject({
          method: 'POST',
          url,
          headers: { ...headers, 'idempotency-key': randomUUID() },
          payload: body(p),
        })
      ).statusCode,
    ).toBe(422);
    for (const [name, value, code] of [
      ['x-company-id', randomUUID(), 403],
      ['x-warehouse-id', randomUUID(), 401],
    ] as const)
      expect(
        (
          await http.app.inject({
            method: 'POST',
            url,
            headers: { ...http.headers(), [name]: value, 'idempotency-key': randomUUID() },
            payload: body(p),
          })
        ).statusCode,
      ).toBe(code);
    const denied = await f.newManualActor([]);
    expect((await post(url, body(p), randomUUID(), denied)).statusCode).toBe(403);
    checks.push('HTTP_STRICT_BODY_PERMISSION_COMPANY_POS_SCOPE');
  }, 15000);
  it('06 delivery APPROVE/replay hanya satu reservasi dan witness', async () => {
    const p = await prepare(true),
      key = randomUUID(),
      r = await act(p, 'APPROVE', key);
    expect(r.statusCode).toBe(201);
    const replay = await act(p, 'APPROVE', key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json<{ data: unknown }>().data).toEqual(r.json<{ data: unknown }>().data);
    expect(
      (
        await sql`SELECT (SELECT count(*) FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}) reservations,(SELECT count(*) FROM sales_order_confirmations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}) confirmations,(SELECT count(*) FROM sales_order_approval_outcomes WHERE company_id=${f.company} AND sales_order_id=${p.order.id}) outcomes`.execute(
          f.db,
        )
      ).rows[0],
    ).toEqual({ reservations: '1', confirmations: '1', outcomes: '1' });
    expect((await recover(p, { ...body(p), expected_version: 3 })).statusCode).toBe(409);
    checks.push('HTTP_APPROVE_DELIVERY_EXACT_REPLAY_ONE_RESERVATION_WITNESS');
  }, 15000);
  it('07 dua checker memenuhi quorum IN_REVIEW -> APPROVED, tanpa reserve dini', async () => {
    await sql`UPDATE approval_policy_steps SET min_approvals=2 WHERE company_id=${f.company} AND id=${f.orderApprovalStep}`.execute(
      f.db,
    );
    let p: Pending;
    try {
      p = await prepare(true);
    } finally {
      await sql`UPDATE approval_policy_steps SET min_approvals=1 WHERE company_id=${f.company} AND id=${f.orderApprovalStep}`.execute(
        f.db,
      );
    }
    const first = await act(p, 'APPROVE');
    expect(first.statusCode).toBe(201);
    expect(first.json<{ data: { approval: { status: string } } }>().data.approval.status).toBe(
      'IN_REVIEW',
    );
    expect(
      (
        await sql`SELECT id FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(0);
    const second = await f.newManualActor([f.checkerRole]);
    // Endpoint F0-B existing mensyaratkan company scope; fixture kedua mendapat scope sintetis itu.
    // Tidak mengubah guard F0-B atau assignment usaha.
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${second.userId},'COMPANY',${f.company},'ALLOW',${f.actor.userId})`.execute(
      f.db,
    );
    const r = await act(p, 'APPROVE', randomUUID(), second, 2);
    expect(r.statusCode).toBe(201);
    expect(r.json<{ data: { approval: { status: string } } }>().data.approval.status).toBe(
      'APPROVED',
    );
    checks.push('HTTP_MULTI_CHECKER_IN_REVIEW_ONLY_FINAL_APPROVE_RESERVES');
  }, 15000);
  it('08 checker DENY diperiksa pada aksi dan replay', async () => {
    const p = await prepare(),
      key = randomUUID();
    expect((await act(p, 'RETURN', key)).statusCode).toBe(201);
    const role = await f.newDenyRole('sales.price.below_minimum.approve');
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.checker.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      expect((await act(p, 'RETURN', key)).statusCode).toBe(403);
    } finally {
      await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${f.checker.userId} AND role_id=${role}`.execute(
        f.db,
      );
    }
    checks.push('HTTP_CHECKER_DENY_BEFORE_REPLAY');
  }, 15000);
  it('09 dua recovery bersamaan menghasilkan satu outcome', async () => {
    const p = await prepare(true);
    expect((await act(p, 'REJECT')).statusCode).toBe(201);
    const responses = await Promise.all([recover(p, body(p)), recover(p, body(p, 'CANCEL'))]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(
      (
        await sql`SELECT id FROM sales_order_approval_outcomes WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    checks.push('HTTP_CONCURRENT_REVISE_CANCEL_ONE_OUTCOME');
  }, 15000);
  it('10 legacy request terbuka tidak ditinggalkan oleh pengajuan pesanan baru', async () => {
    const prepared = await f.prepareOrder(),
      old = await f.manual.requestApproval(
        f.cashier,
        randomUUID(),
        prepared.proposal.id,
        f.requests,
      );
    const canonical = await f.db
      .transaction()
      .execute((trx) => f.manual.proposal(trx, f.cashier, prepared.proposal.id));
    const proposal = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      {
        ...canonical.input_json,
        lines: canonical.input_json.lines.map((l) => ({ ...l, note: 'Proposal baru sintetis' })),
      },
      f.context,
    );
    const submit = () =>
      post(`/api/v1/sales-orders/${prepared.order.id}/confirm`, {
        expected_version: 1,
        manual_proposal_id: proposal.id,
      });
    expect((await submit()).statusCode).toBe(409);
    expect(
      (
        await sql<{
          status: string;
          version_no: number;
        }>`SELECT status,version_no FROM sales_orders WHERE company_id=${f.company} AND id=${prepared.order.id}`.execute(
          f.db,
        )
      ).rows[0],
    ).toMatchObject({ status: 'DRAFT', version_no: 1 });
    expect(
      (
        await post(
          `/api/v1/approval-requests/${old.id}/actions`,
          {
            action: 'CANCEL',
            expected_version: 1,
            comment: 'Tutup request legacy canonical sebelum pengajuan baru',
          },
          randomUUID(),
          f.checker,
        )
      ).statusCode,
    ).toBe(201);
    expect((await submit()).statusCode).toBe(200);
    checks.push('HTTP_OPEN_LEGACY_REQUEST_BLOCKS_UNTIL_CANONICAL_CLOSE');
  }, 20000);
  it('11 histori legacy immutable tidak menghalangi proposal setelah writer menghitung ulang', async () => {
    const applied = await f.applied({ price: '9.50' });
    const original = (
      await sql`SELECT to_jsonb(a) row FROM sales_manual_price_applications a WHERE company_id=${f.company} AND sales_order_id=${applied.order.id}`.execute(
        f.db,
      )
    ).rows;
    const saved = await f.writer.update(
      f.cashier,
      randomUUID(),
      applied.order.id,
      2,
      { fulfillment_type: 'PICKUP' },
      f.context,
    );
    const proposal = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      {
        order_id: saved.id,
        expected_order_version: 3,
        lines: saved.items.map((l) => ({
          line_id: l.id,
          price_override: '7.00',
          line_discount_amount: '0.00',
          reason_code_id: f.manualReason,
          note: 'Revisi sesudah hitung ulang',
          attachment_ids: [],
        })),
        invoice_discount_amount: '0.00',
      },
      f.context,
    );
    const r = await post(`/api/v1/sales-orders/${saved.id}/confirm`, {
      expected_version: 3,
      manual_proposal_id: proposal.id,
    });
    expect(r.statusCode).toBe(200);
    const pending = r.json<{ data: Receipt }>().data;
    expect(pending).toMatchObject({ status: 'PENDING_APPROVAL', version_no: 4 });
    expect(
      (
        await post(
          `/api/v1/approval-requests/${pending.approval_request_id}/actions`,
          { action: 'REJECT', expected_version: 1, comment: 'Revisi legacy canonical' },
          randomUUID(),
          f.checker,
        )
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await post(`/api/v1/sales-orders/${saved.id}/approval-recovery`, {
          expected_version: 4,
          approval_request_id: pending.approval_request_id,
          resolution: 'REVISE',
          note: 'Pemulihan versi empat sintetis',
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await sql`SELECT to_jsonb(a) row FROM sales_manual_price_applications a WHERE company_id=${f.company} AND sales_order_id=${applied.order.id}`.execute(
          f.db,
        )
      ).rows,
    ).toEqual(original);
    checks.push('HTTP_REPRICED_WRITER_VERSION_WITH_IMMUTABLE_LEGACY_APPLICATION');
  }, 20000);
  it('12 penugasan role dicabut menutup baca dan replay walaupun izin dasar masih ada', async () => {
    const p = await prepare(),
      checker = await f.newManualActor([f.checkerRole]),
      key = randomUUID();
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${checker.userId},'COMPANY',${f.company},'ALLOW',${f.actor.userId})`.execute(
      f.db,
    );
    expect((await act(p, 'RETURN', key, checker)).statusCode).toBe(201);
    expect((await act(p, 'RETURN', key, checker)).statusCode).toBe(201);
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${'ALT_' + role},'Role sintetis tanpa penugasan',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('sales.order.read','sales.order.approve','sales.price.below_minimum.approve','approval.request.read','approval.action.create')`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${checker.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${checker.userId} AND role_id=${f.checkerRole}`.execute(
      f.db,
    );
    expect((await act(p, 'RETURN', key, checker)).statusCode).toBe(404);
    expect(
      (
        await http.app.inject({
          url: `/api/v1/approval-requests/${p.receipt.approval_request_id}`,
          headers: http.headers(checker),
        })
      ).statusCode,
    ).toBe(404);
    checks.push('HTTP_CURRENT_ASSIGNED_ROLE_REQUIRED_FOR_READ_AND_REPLAY');
  }, 20000);
  it('13 producer domain menolak request kedua pada attempt terminal yang sudah terikat', async () => {
    const p = await prepare();
    expect((await act(p, 'REJECT')).statusCode).toBe(201);
    const attempt = await f.db
      .transaction()
      .execute((trx) => f.approvalService.row(trx, f.cashier, p.receipt.approval_attempt_id));
    await expect(
      f.requests.create(f.cashier, randomUUID(), {
        subjectType: 'sales.order_confirmation',
        subjectId: attempt.id,
        actionCode: 'sales.order.approve',
        expectedSubjectVersion: 2,
        payloadSchemaVersion: 1,
        proposedPayload: f.approvalService.payload(attempt),
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(
      (
        await sql`SELECT id FROM approval_requests WHERE company_id=${f.company} AND subject_type='sales.order_confirmation' AND subject_id=${attempt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect((await recover(p)).statusCode).toBe(200);
    checks.push('HTTP_BOUND_ATTEMPT_CANNOT_CREATE_SECOND_UNLINKED_REQUEST');
  }, 20000);
});
