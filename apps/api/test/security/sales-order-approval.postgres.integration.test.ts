import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesReservationFixture } from '../helpers/sales-reservation.fixture.js';
import {
  SalesOrderApprovalService,
  SALES_ORDER_APPROVAL_ACTION,
} from '../../src/modules/sales/sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from '../../src/modules/sales/sales-order-approval.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';

describe.skipIf(!process.env.LOCAL024_RUN)('LOCAL025-P7 DEC001/002 G2 canonical', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesReservationFixture>>,
    service: SalesOrderApprovalService,
    confirm: SalesConfirmService,
    policy: string;
  const proof = {
    result: 'FAIL',
    checks: [] as string[],
    canonicalLifecycle: true,
    statusSqlInjected: false,
    tables: 97,
  };
  type Pending = {
    order: Awaited<ReturnType<typeof f.applied>>['order'];
    proposal: Awaited<ReturnType<typeof f.applied>>['proposal'];
    receipt: {
      id: string;
      version_no: number;
      approval_request_id: string;
      approval_attempt_id: string;
      status: string;
    };
    key: string;
  };
  const pending = async (delivery = false, qty = '1.0000', customer: string | null = null) => {
    const order = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({
        fulfillment_type: delivery ? 'DELIVERY' : 'PICKUP',
        customer_id: customer,
        items: (qty === '6.0000' ? Array.from({ length: 6 }, () => '1.0000') : [qty]).map((q) => ({
          sku_id: f.draftSku.id,
          unit_id: f.draftUnit.id,
          qty: q,
        })),
      }),
      f.context,
    );
    const proposal = await f.manual.prepare(
        f.cashier,
        randomUUID(),
        {
          order_id: order.id,
          expected_order_version: 1,
          lines: order.items.map((l) => ({
            line_id: l.id,
            price_override: '7.00',
            line_discount_amount: '0.00',
            reason_code_id: f.manualReason,
            note: 'Konfirmasi manual sintetis',
            attachment_ids: [],
          })),
          invoice_discount_amount: '0.00',
        },
        f.context,
      ),
      key = randomUUID();
    const receipt = await confirm.confirm(
      f.cashier,
      key,
      order.id,
      { expected_version: 1, manual_proposal_id: proposal.id },
      f.context,
    );
    return { order, proposal, key, receipt: receipt as unknown as Pending['receipt'] };
  };
  const action = (p: Pending, act: 'APPROVE' | 'RETURN' | 'REJECT' | 'CANCEL', actor = f.checker) =>
    f.actions.record(actor, p.receipt.approval_request_id, randomUUID(), {
      action: act,
      expectedVersion: 1,
      ...(act === 'APPROVE' ? {} : { comment: 'Keputusan canonical sintetis' }),
    });
  const recover = (
    p: Pending,
    resolution: 'REVISE' | 'CANCEL' = 'REVISE',
    key = randomUUID(),
    changes: Record<string, unknown> = {},
  ) =>
    service.recover(
      f.cashier,
      key,
      p.order.id,
      {
        expected_version: 2,
        approval_request_id: p.receipt.approval_request_id,
        resolution,
        note: 'Pemulihan sintetis atas request terminal',
        ...(resolution === 'CANCEL' ? { reason_code_id: f.cancelReason } : {}),
        ...changes,
      },
      f.context,
    );
  const header = (p: Pending) =>
    f.db.transaction().execute((trx) => service.header(trx, f.company, p.order.id));
  const request = (p: Pending) =>
    f.db.transaction().execute(
      async (trx) =>
        (
          await sql<{
            status: string;
            version_no: number;
            expires_at: Date | null;
          }>`SELECT status,version_no,expires_at FROM approval_requests WHERE company_id=${f.company} AND id=${p.receipt.approval_request_id}`.execute(
            trx,
          )
        ).rows[0]!,
    );
  async function domain() {
    const result: Record<string, unknown[]> = {};
    for (const table of [
      'sales_orders',
      'sales_order_items',
      'sales_order_adjustments',
      'sales_order_confirmations',
      'sales_order_cancellations',
      'sales_order_approval_attempts',
      'sales_order_approval_bindings',
      'sales_order_approval_outcomes',
      'stock_reservations',
      'stock_balances',
      'inventory_ledger',
      'idempotency_keys',
      'outbox_events',
    ])
      result[table] = (
        await sql`SELECT to_jsonb(t) r FROM ${sql.table(table)} t ORDER BY to_jsonb(t)::text`.execute(
          f.db,
        )
      ).rows;
    return result;
  }
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesReservationFixture(pg.database);
    await f.db.transaction().execute((trx) => f.runtime.assert(trx));
    // Hanya fixture disposable yang diverifikasi; tidak ada grant/config usaha.
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('sales.order.approve','sales.order.read') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    service = new SalesOrderApprovalService(f.manual, f.requests, f.reservations);
    new SalesOrderApprovalAdapter(f.registry, service).onModuleInit();
    confirm = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.adapter,
      f.reservations,
      service,
    );
    const reservation = await f.policy.create(f.actor, randomUUID(), f.policyInput());
    await f.activateReservationPolicy(reservation);
    const wait = new Date(reservation.effective_from).getTime() - Date.now() + 25;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policy},${f.company},'sales',${SALES_ORDER_APPROVAL_ACTION},'COUNTER',${f.counter},'{"below_minimum":true}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
  }, 90000);
  afterAll(async () => {
    proof.result =
      proof.checks.length === (process.env.LOCAL025_APPROVAL_TEST_MODE === 'race' ? 1 : 17)
        ? 'PASS'
        : 'FAIL';
    try {
      await writeFile(
        join(process.env.LOCAL024_OUTPUT!, 'sales-order-approval-proof.json'),
        JSON.stringify(proof, null, 2),
      );
    } finally {
      await pg?.close();
    }
  });
  it('AC-CMD02-01/04 confirm menyimpan pending/request atomik dan replay tetap sama', async () => {
    const p = await pending();
    expect(p.receipt.status).toBe('PENDING_APPROVAL');
    expect(await header(p)).toMatchObject({
      status: 'PENDING_APPROVAL',
      version_no: 2,
      grand_total: p.order.grand_total,
    });
    expect(await request(p)).toMatchObject({ status: 'PENDING', version_no: 1 });
    const before = await domain();
    expect(
      await confirm.confirm(
        f.cashier,
        p.key,
        p.order.id,
        { expected_version: 1, manual_proposal_id: p.proposal.id },
        f.context,
      ),
    ).toEqual(p.receipt);
    expect(await domain()).toEqual(before);
    await expect(
      confirm.confirm(
        f.cashier,
        p.key,
        p.order.id,
        { expected_version: 2, manual_proposal_id: p.proposal.id },
        f.context,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    proof.checks.push(
      'DRAFT1 -> PENDING2 + request canonical; replay sama; harga/stok belum diterapkan',
    );
  });
  it('AC-CMD14-01 checker independen APPROVE menerapkan harga dan snapshot tanpa pembayaran', async () => {
    const p = await pending();
    await expect(action(p, 'APPROVE', f.cashier)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const result = await action(p, 'APPROVE');
    expect(result.approval.status).toBe('APPROVED');
    expect(await header(p)).toMatchObject({
      status: 'APPROVED',
      version_no: 3,
      payment_status: 'NOT_STARTED',
    });
    const line = (
      await sql<{
        selling_price: string;
      }>`SELECT selling_price FROM sales_order_items WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(line.selling_price).toBe('7.00');
    const before = await domain();
    await expect(recover(p, 'REVISE', randomUUID(), { expected_version: 3 })).rejects.toMatchObject(
      { code: 'STATE_CONFLICT' },
    );
    expect(await domain()).toEqual(before);
    proof.checks.push('APPROVE F0-B nyata -> APPROVED3 harga7; self approval/G2 APPROVED ditolak');
  });
  it('DEC002 RETURN atomik, PATCH mempertahankan RETURNED lalu confirm canonical', async () => {
    const p = await pending();
    await action(p, 'RETURN');
    expect(await request(p)).toMatchObject({ status: 'RETURNED' });
    expect(await header(p)).toMatchObject({ status: 'RETURNED', version_no: 3 });
    const saved = await f.writer.update(
      f.cashier,
      randomUUID(),
      p.order.id,
      3,
      { fulfillment_type: 'PICKUP' },
      f.context,
    );
    expect(saved).toMatchObject({ status: 'RETURNED', version_no: 4 });
    const receipt = await confirm.confirm(
      f.cashier,
      randomUUID(),
      p.order.id,
      { expected_version: 4 },
      f.context,
    );
    expect(receipt).toMatchObject({ status: 'CONFIRMED', version_no: 5 });
    expect(await request(p)).toMatchObject({ status: 'RETURNED' });
    proof.checks.push(
      'RETURN request/order atomik; edit RETURNED3->4; confirm5 tanpa menulis ulang request lama',
    );
  });
  it('G2 REJECTED -> REVISE; replay receipt historis sesudah edit', async () => {
    const p = await pending();
    await action(p, 'REJECT');
    const old = await request(p),
      key = randomUUID();
    const receipt = await recover(p, 'REVISE', key);
    expect(receipt).toMatchObject({ status: 'RETURNED', version_no: 3 });
    await f.writer.update(
      f.cashier,
      randomUUID(),
      p.order.id,
      3,
      { fulfillment_type: 'PICKUP' },
      f.context,
    );
    const before = await domain();
    expect(await recover(p, 'REVISE', key)).toEqual(receipt);
    expect(await request(p)).toEqual(old);
    expect(await domain()).toEqual(before);
    await expect(recover(p, 'REVISE', key, { note: 'Payload berubah' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    proof.checks.push(
      'REJECT canonical -> G2 REVISE3; replay setelah edit4; request lama immutable',
    );
  });
  it('G2 CANCELLED melalui CANCEL canonical lalu pembatalan order beralasan', async () => {
    const p = await pending();
    await action(p, 'CANCEL');
    expect(await request(p)).toMatchObject({ status: 'CANCELLED' });
    await recover(p, 'CANCEL');
    expect(await header(p)).toMatchObject({ status: 'CANCELLED', version_no: 3 });
    const rows = (
      await sql`SELECT id FROM sales_order_cancellations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
        f.db,
      )
    ).rows;
    expect(rows).toHaveLength(1);
    proof.checks.push('CANCEL request nyata -> G2 CANCEL order dengan witness pembatalan');
  });
  it('G2 request terbuka, salah order, stale versi dan alasan invalid tidak mengubah domain', async () => {
    const p = await pending(),
      other = await pending();
    let before = await domain();
    await expect(recover(p)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(recover(p, 'REVISE', randomUUID(), { expected_version: 1 })).rejects.toMatchObject(
      { code: 'VERSION_CONFLICT' },
    );
    await expect(
      recover(p, 'REVISE', randomUUID(), {
        approval_request_id: other.receipt.approval_request_id,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await domain()).toEqual(before);
    await action(p, 'REJECT');
    before = await domain();
    await expect(
      recover(p, 'CANCEL', randomUUID(), { reason_code_id: randomUUID() }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await domain()).toEqual(before);
    proof.checks.push('Open/foreign/stale/invalid reason ditolak tanpa efek parsial');
  });
  it('G2 DENY/sesi/epoch/scope juga dievaluasi sebelum replay', async () => {
    const p = await pending();
    await action(p, 'REJECT');
    const key = randomUUID();
    await recover(p, 'REVISE', key);
    const denied = await f.newDenyRole('sales.order.update');
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.cashier.userId},${denied},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    const body = {
      expected_version: 2,
      approval_request_id: p.receipt.approval_request_id,
      resolution: 'REVISE',
      note: 'Pemulihan sintetis atas request terminal',
    };
    await expect(
      service.recover(f.cashier, key, p.order.id, body, f.context),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${f.cashier.userId} AND role_id=${denied}`.execute(
      f.db,
    );
    await expect(
      service.recover(
        { ...f.cashier, securityEpoch: f.cashier.securityEpoch + 1 },
        key,
        p.order.id,
        body,
        f.context,
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      service.recover(f.cashier, key, p.order.id, body, {
        ...f.context,
        warehouse_id: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(await service.recover(f.cashier, key, p.order.id, body, f.context)).toMatchObject({
      status: 'RETURNED',
    });
    proof.checks.push(
      'Replay memerlukan otoritas update/sesi/epoch/warehouse terkini; DENY menang',
    );
  });
  it('G2 gagal audit menggulung witness/status/idempotensi/outbox', async () => {
    const p = await pending();
    await action(p, 'REJECT');
    const before = await domain(),
      append = f.audit.append.bind(f.audit);
    const spy = vi.spyOn(f.audit, 'append').mockImplementation(async (trx, input) => {
      if (input.action === 'sales.order.approval_recovered') throw Error('Fault audit sintetis');
      return append(trx, input);
    });
    try {
      await expect(recover(p)).rejects.toThrow('Fault audit sintetis');
    } finally {
      spy.mockRestore();
    }
    expect(await domain()).toEqual(before);
    proof.checks.push('Fault audit recovery rollback seluruh domain/key/event');
  });
  it('APPROVE sesudah perubahan izin maker ditolak, RETURN tetap dapat memperbaiki', async () => {
    const p = await pending(),
      deny = await f.newDenyRole('sales.price.override');
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.cashier.userId},${deny},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    try {
      await expect(action(p, 'APPROVE')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(await header(p)).toMatchObject({ status: 'PENDING_APPROVAL' });
      await action(p, 'RETURN');
      expect(await header(p)).toMatchObject({ status: 'RETURNED' });
    } finally {
      await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.company} AND user_id=${f.cashier.userId} AND role_id=${deny}`.execute(
        f.db,
      );
    }
    proof.checks.push(
      'Maker DENY menutup APPROVE; RETURN tidak menerapkan harga atau memerlukan maker tetap aktif',
    );
  });
  it('Delivery pending tidak reserve; APPROVE reserve, cancel melepas hanya milik order', async () => {
    const p = await pending(true);
    const rows = async () =>
      (
        await sql<{
          status: string;
          expires_at: Date | null;
        }>`SELECT status,expires_at FROM stock_reservations WHERE company_id=${f.company} AND sales_order_id=${p.order.id}`.execute(
          f.db,
        )
      ).rows;
    expect(await rows()).toHaveLength(0);
    await action(p, 'APPROVE');
    expect(await rows()).toEqual([{ status: 'ACTIVE', expires_at: null }]);
    expect(await header(p)).toMatchObject({ status: 'APPROVED', version_no: 3 });
    await f.cancel.cancel(
      f.cashier,
      randomUUID(),
      p.order.id,
      {
        expected_version: 3,
        reason_code_id: f.cancelReason,
        note: 'Pembatalan pengiriman sintetis',
      },
      f.context,
    );
    expect(await rows()).toEqual([{ status: 'CANCELLED', expires_at: null }]);
    proof.checks.push(
      'Delivery PENDING tanpa reserve; APPROVE reserve ACTIVE tanpa expiry; cancel melepas milik order',
    );
  });
  it('Delivery RETURN/edit/resubmit membuat attempt baru dan menjaga request lama', async () => {
    const p = await pending(true);
    await action(p, 'RETURN');
    const previous = await request(p);
    const saved = await f.writer.update(
      f.cashier,
      randomUUID(),
      p.order.id,
      3,
      { fulfillment_type: 'DELIVERY' },
      f.context,
    );
    const input = {
      order_id: p.order.id,
      expected_order_version: 4,
      lines: saved.items.map((l) => ({
        line_id: l.id,
        price_override: '7.00',
        line_discount_amount: '0.00',
        reason_code_id: f.manualReason,
        note: 'Revisi sintetis',
        attachment_ids: [],
      })),
      invoice_discount_amount: '0.00',
    };
    const proposal = await f.manual.prepare(f.cashier, randomUUID(), input, f.context);
    const r = (await confirm.confirm(
      f.cashier,
      randomUUID(),
      p.order.id,
      { expected_version: 4, manual_proposal_id: proposal.id },
      f.context,
    )) as unknown as Pending['receipt'];
    expect(r).toMatchObject({ status: 'PENDING_APPROVAL', version_no: 5 });
    expect(r.approval_request_id).not.toBe(p.receipt.approval_request_id);
    await f.actions.record(f.checker, r.approval_request_id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    expect(await header(p)).toMatchObject({ status: 'APPROVED', version_no: 6 });
    expect(await request(p)).toEqual(previous);
    await f.cancel.cancel(
      f.cashier,
      randomUUID(),
      p.order.id,
      { expected_version: 6, reason_code_id: f.cancelReason, note: 'Selesai pengujian sintetis' },
      f.context,
    );
    proof.checks.push(
      'Delivery RETURN3/edit4/PENDING5/APPROVED6, attempt/request baru tanpa mengubah riwayat lama',
    );
  });
  it('Dua delivery pending bersaing stok, hanya persetujuan pertama reserve', async () => {
    const a = await pending(true, '6.0000'),
      b = await pending(true, '6.0000');
    await action(a, 'APPROVE');
    const before = await domain();
    await expect(action(b, 'APPROVE')).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await header(b)).toMatchObject({ status: 'PENDING_APPROVAL' });
    expect(await domain()).toEqual(before);
    await f.cancel.cancel(
      f.cashier,
      randomUUID(),
      a.order.id,
      { expected_version: 3, reason_code_id: f.cancelReason, note: 'Lepas reservasi pengujian' },
      f.context,
    );
    await action(b, 'RETURN');
    proof.checks.push(
      'Stok direvalidasi saat APPROVE; approval kedua gagal atomik, tidak overreserve',
    );
  }, 30000);
  it('APPROVE gagal audit menggulung action, harga, reservasi, cache dan witness', async () => {
    const p = await pending(true),
      before = await domain(),
      original = f.audit.append.bind(f.audit);
    const spy = vi.spyOn(f.audit, 'append').mockImplementation(async (trx, input) => {
      if (input.action === 'sales.order.approved') throw Error('Fault approval sintetis');
      return original(trx, input);
    });
    try {
      await expect(action(p, 'APPROVE')).rejects.toThrow('Fault approval sintetis');
    } finally {
      spy.mockRestore();
    }
    expect(await domain()).toEqual(before);
    expect(await request(p)).toMatchObject({ status: 'PENDING', version_no: 1 });
    await action(p, 'RETURN');
    proof.checks.push(
      'Fault approval setelah reserve/price write rollback seluruh domain dan action/key',
    );
  });
  it('Customer canonical berubah: APPROVE ditolak, RETURN tetap tersedia', async () => {
    const c = await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      f.input({ name: 'Customer pending sintetis' }),
    );
    const p = await pending(false, '1.0000', c.id);
    await f.customerService.saveCustomer(
      f.actor,
      randomUUID(),
      { name: 'Customer revisi master sintetis' },
      c.id,
      c.version_no,
    );
    await expect(action(p, 'APPROVE')).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await header(p)).toMatchObject({ status: 'PENDING_APPROVAL' });
    await action(p, 'RETURN');
    proof.checks.push(
      'Versi customer berubah canonical menutup approval tanpa menutup jalan RETURN',
    );
  });
  it('Witness SQL UPDATE/DELETE ditolak; aksi command tetap satu kali', async () => {
    const p = await pending();
    await action(p, 'REJECT');
    const key = randomUUID();
    const result = await recover(p, 'REVISE', key);
    const before = await domain();
    await expect(
      sql`UPDATE sales_order_approval_attempts SET snapshot_hash=${'0'.repeat(64)} WHERE company_id=${f.company} AND id=${p.receipt.approval_attempt_id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      sql`DELETE FROM sales_order_approval_outcomes WHERE company_id=${f.company} AND attempt_id=${p.receipt.approval_attempt_id}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await recover(p, 'REVISE', key)).toEqual(result);
    expect(await domain()).toEqual(before);
    proof.checks.push('Witness attempt/outcome append-only dan replay tidak menambah efek');
  });
  it('Policy delivery dinonaktifkan setelah pending: APPROVE tertutup, RETURN sah', async () => {
    const p = await pending(true);
    const current = (
      await sql<{
        id: string;
      }>`SELECT id FROM sales_reservation_policies WHERE company_id=${f.company} AND active`.execute(
        f.db,
      )
    ).rows[0]!;
    const row = await f.db.transaction().execute((trx) => f.policy.row(trx, f.actor, current.id));
    await f.activateReservationPolicy(row, false);
    await expect(action(p, 'APPROVE')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(await header(p)).toMatchObject({ status: 'PENDING_APPROVAL' });
    await action(p, 'RETURN');
    proof.checks.push('Policy reservasi nonaktif menutup approval delivery; tidak memilih default');
  });
  it('G2 EXPIRED dimaterialisasi core dari waktu nyata, lalu REVISE tanpa SQL status', async () => {
    // Hanya konfigurasi fixture expiry satu menit; tidak mengubah request atau mengarang waktu server.
    await sql`UPDATE approval_policies SET expires_after_minutes=1,version_no=version_no+1 WHERE company_id=${f.company} AND id=${policy}`.execute(
      f.db,
    );
    const p = await pending(),
      r = await request(p);
    expect(r.expires_at).not.toBeNull();
    const wait = r.expires_at!.getTime() - Date.now() + 50;
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    await expect(action(p, 'RETURN')).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    expect(await request(p)).toMatchObject({ status: 'EXPIRED' });
    await recover(p);
    expect(await header(p)).toMatchObject({ status: 'RETURNED' });
    proof.checks.push(
      'Waktu expiry aktual -> core EXPIRED canonical -> G2 REVISE; nol injeksi status SQL',
    );
  }, 75000);
});
