import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { asOwner } from '../helpers/owner-direct.fixture.js';
import { salesOnlyFixture } from '../helpers/sales-only.fixture.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { CashSessionOpenService } from '../../src/modules/cash-sessions/cash-session-open.service.js';
import { CashSessionCloseService } from '../../src/modules/cash-sessions/cash-session-close.service.js';
import { CashSessionClosingAdapter } from '../../src/modules/cash-sessions/cash-session-closing.adapter.js';
import { PaymentReceiptCancelService } from '../../src/modules/payments/payment-receipt-cancel.service.js';

// CMD-13 / CSH-CLOSE-01..04 (Owner 2026-11-05) + SIP-06 draft rule (Owner 2026-11-14).
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')('CMD-13 tutup kas harian', () => {
  let pg: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof salesOnlyFixture>>,
    opener: CashSessionOpenService,
    closer: CashSessionCloseService,
    canceller: PaymentReceiptCancelService,
    variance: string,
    cancelReason: string,
    method: string,
    policy: string;
  const cashTables = [
    'cash_sessions',
    'cash_counts',
    'cash_session_closings',
    'approval_requests',
    'audit_logs',
    'outbox_events',
  ];
  const snap = async () => {
    const result: Record<string, unknown[]> = {};
    for (const t of cashTables)
      result[t] = (
        await sql`SELECT to_jsonb(t) r FROM ${sql.table(t)} t WHERE company_id=${f.company} ORDER BY to_jsonb(t)::text`.execute(
          f.db,
        )
      ).rows;
    return result;
  };
  const reject = async (work: () => Promise<unknown>, match: Record<string, unknown>) => {
    const before = await snap();
    await expect(work()).rejects.toMatchObject(match);
    expect(await snap()).toEqual(before);
  };
  const open = (amount: string) =>
    opener.open(f.cashier, randomUUID(), { counter_id: f.counter, opening_amount: amount });
  const close = (
    id: string,
    version: number,
    counted: string,
    extra: Record<string, unknown> = {},
    key = randomUUID(),
  ) =>
    closer.close(f.cashier, key, id, {
      expected_version: version,
      counted_amount: counted,
      ...extra,
    });
  const session = async (id: string) =>
    (
      await sql<{
        status: string;
        version_no: number;
        actual: string | null;
        variance: string | null;
        closed_by: string | null;
      }>`SELECT status,version_no,actual_amount_cache::text actual,variance_amount_cache::text variance,closed_by
          FROM cash_sessions WHERE id=${id}::uuid`.execute(f.db)
    ).rows[0]!;
  const act = (
    actor: typeof f.checker,
    request: string,
    action: 'APPROVE' | 'RETURN' | 'REJECT',
    comment?: string,
  ) =>
    f.actions.record(actor, request, randomUUID(), {
      action,
      expectedVersion: 1,
      ...(comment ? { comment } : {}),
    });

  beforeAll(async () => {
    pg = await pricingPostgres();
    f = await salesOnlyFixture(pg.database, { live: true });
    const numbers = new DocumentNumberService(f.audit);
    opener = new CashSessionOpenService(
      f.db,
      f.writer.access,
      f.idempotency,
      f.audit,
      f.outbox,
      numbers,
    );
    closer = new CashSessionCloseService(
      f.db,
      f.writer.access,
      f.idempotency,
      f.audit,
      f.outbox,
      f.requests,
    );
    canceller = new PaymentReceiptCancelService(
      f.db,
      f.writer.access,
      f.idempotency,
      f.audit,
      f.outbox,
    );
    new CashSessionClosingAdapter(f.registry, f.writer.access).onModuleInit();
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('cash.session.open','cash.session.close','payment.receipt.cancel')
        ON CONFLICT DO NOTHING`.execute(f.db);
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
        VALUES(${randomUUID()},${f.company},NULL,'CASH_SESSION','KAS-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    variance = randomUUID();
    cancelReason = randomUUID();
    method = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
        (${variance},${f.company},'cash.variance','HITUNG','Salah hitung',${f.actor.userId}),
        (${cancelReason},${f.company},'payment.cancel','SALAH','Salah input',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
        VALUES(${method},${f.company},'TUNAI','Tunai','CASH',${f.actor.userId})`.execute(f.db);
  }, 90000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 hitungan pas: kas langsung CLOSED, kirim ulang tidak mengubah apa pun', async () => {
    const s = await open('100000.00');
    const key = randomUUID();
    const r = await close(s.id, 1, '100000.00', {}, key);
    expect(r).toMatchObject({
      status: 'CLOSED',
      expected_amount: '100000.00',
      actual_amount: '100000.00',
      variance_amount: '0.00',
      approval_request_id: null,
      attempt_no: 1,
    });
    const before = await snap();
    expect(await close(s.id, 1, '100000.00', {}, key)).toEqual(r);
    expect(await snap()).toEqual(before);
    expect(await session(s.id)).toMatchObject({
      status: 'CLOSED',
      actual: '100000.00',
      variance: '0.00',
      closed_by: f.cashier.userId,
    });
    const count = (
      await sql<{
        count_type: string;
      }>`SELECT count_type FROM cash_counts WHERE cash_session_id=${s.id}::uuid`.execute(f.db)
    ).rows;
    expect(count).toEqual([{ count_type: 'CLOSING' }]);
    // A closed drawer is history: the database refuses any change.
    await expect(
      sql`UPDATE cash_sessions SET version_no=version_no+1 WHERE id=${s.id}::uuid`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
  }, 30000);

  it('02 draf struk yang belum diposting menahan tutup kas sampai dibatalkan', async () => {
    const s = await open('50000.00');
    const receipt = randomUUID();
    await f.db.transaction().execute(async (trx) => {
      await sql`INSERT INTO payment_receipts(id,company_id,branch_id,document_no,status,created_by,received_at,
            total_amount,unallocated_amount_cache,cash_session_id)
          VALUES(${receipt},${f.company},${f.branch},${'KW-' + receipt.slice(0, 8)},'DRAFT',${f.cashier.userId},now(),
            10000,10000,${s.id}::uuid)`.execute(trx);
      await sql`INSERT INTO payment_lines(id,company_id,line_no,payment_receipt_id,payment_method_id,amount,settlement_status)
          VALUES(${randomUUID()},${f.company},1,${receipt},${method},10000,'UNSETTLED')`.execute(
        trx,
      );
    });
    await reject(() => close(s.id, 1, '50000.00'), {
      code: 'STATE_CONFLICT',
      fieldErrors: [expect.objectContaining({ code: 'UNPOSTED_RECEIPT' })],
    });
    const version = (
      await sql<{
        v: number;
      }>`SELECT version_no v FROM payment_receipts WHERE id=${receipt}`.execute(f.db)
    ).rows[0]!.v;
    // The database refuses a cancel without a reason, even outside the service.
    await expect(
      sql`UPDATE payment_receipts SET status='FAILED',version_no=version_no+1 WHERE id=${receipt}`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const cancelled = await canceller.cancel(f.cashier, randomUUID(), receipt, {
      expected_version: version,
      reason_code_id: cancelReason,
    });
    expect(cancelled).toMatchObject({ status: 'FAILED' });
    expect(await close(s.id, (await session(s.id)).version_no, '50000.00')).toMatchObject({
      status: 'CLOSED',
    });
  }, 30000);

  it('03 selisih tanpa alasan, atau tanpa policy pemeriksa, ditolak tanpa efek', async () => {
    const s = await open('20000.00');
    await reject(() => close(s.id, 1, '19000.00'), {
      code: 'VALIDATION_FAILED',
      fieldErrors: [expect.objectContaining({ code: 'REASON_REQUIRED' })],
    });
    // CSH-CLOSE-03: no approval policy means the close is blocked, never auto-accepted.
    await reject(() => close(s.id, 1, '19000.00', { reason_code_id: variance }), {
      status: 409,
    });
    expect((await session(s.id)).status).toBe('OPEN');
    policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
        VALUES(${policy},${f.company},'cash','cash.session.close_variance','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
        VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
  }, 30000);

  it('04 selisih menunggu pemeriksa; dikembalikan untuk hitung ulang lalu pas', async () => {
    const s = (
      await sql<{
        id: string;
        version_no: number;
      }>`SELECT id,version_no FROM cash_sessions WHERE company_id=${f.company} AND status='OPEN'`.execute(
        f.db,
      )
    ).rows[0]!;
    const r = await close(s.id, s.version_no, '19000.00', {
      reason_code_id: variance,
      note: 'Kurang seribu',
    });
    expect(r).toMatchObject({
      status: 'PENDING_APPROVAL',
      variance_amount: '-1000.00',
      expected_amount: '20000.00',
    });
    expect(await session(s.id)).toMatchObject({
      status: 'PENDING_APPROVAL',
      actual: '19000.00',
      variance: '-1000.00',
    });
    // The cashier cannot approve their own drawer.
    await expect(act(f.cashier, r.approval_request_id!, 'APPROVE')).rejects.toThrow();
    // While waiting, closing again is refused.
    await reject(() => close(s.id, r.version_no, '20000.00'), { code: 'STATE_CONFLICT' });
    await act(f.checker, r.approval_request_id!, 'RETURN', 'Tolong hitung ulang');
    const back = await session(s.id);
    expect(back).toMatchObject({ status: 'CLOSING', actual: null, variance: null });
    const recount = await close(s.id, back.version_no, '20000.00');
    expect(recount).toMatchObject({ status: 'CLOSED', attempt_no: 2, variance_amount: '0.00' });
    const counts = (
      await sql<{
        count_type: string;
        amount: string;
      }>`SELECT count_type,counted_amount::text amount FROM cash_counts WHERE cash_session_id=${s.id}::uuid ORDER BY occurred_at`.execute(
        f.db,
      )
    ).rows;
    // CSH-CLOSE-04: the earlier count is preserved.
    expect(counts).toEqual([
      { count_type: 'CLOSING', amount: '19000.00' },
      { count_type: 'RECOUNT', amount: '20000.00' },
    ]);
  }, 30000);

  it('05 selisih disetujui pemeriksa independen: kas CLOSED dengan selisih tercatat', async () => {
    const s = await open('30000.00');
    const r = await close(s.id, 1, '30500.00', { reason_code_id: variance });
    expect(r).toMatchObject({ status: 'PENDING_APPROVAL', variance_amount: '500.00' });
    await act(f.checker, r.approval_request_id!, 'APPROVE');
    expect(await session(s.id)).toMatchObject({
      status: 'CLOSED',
      actual: '30500.00',
      variance: '500.00',
      closed_by: f.checker.userId,
    });
  }, 30000);

  it('05b OWNER-DIRECT-01 Pemilik yang memegang laci memberlakukan selisihnya sendiri dengan alasan', async () => {
    const s = await open('40000.00');
    const r = await close(s.id, 1, '39000.00', { reason_code_id: variance });
    const owner = { company: f.company, user: f.cashier.userId, approverRole: f.checkerRole };
    await asOwner(f.db, owner, async () => {
      await act(f.cashier, r.approval_request_id!, 'APPROVE', 'Uang receh hilang');
    });
    expect(await session(s.id)).toMatchObject({
      status: 'CLOSED',
      variance: '-1000.00',
      closed_by: f.cashier.userId,
    });
  }, 30000);

  it('06 selisih ditolak: kasir menghitung ulang dan mengajukan lagi', async () => {
    const s = await open('10000.00');
    const first = await close(s.id, 1, '9000.00', { reason_code_id: variance });
    await act(f.checker, first.approval_request_id!, 'REJECT', 'Tidak sesuai');
    expect((await session(s.id)).status).toBe('PENDING_APPROVAL');
    const second = await close(s.id, first.version_no, '9500.00', { reason_code_id: variance });
    expect(second).toMatchObject({ status: 'PENDING_APPROVAL', attempt_no: 2 });
    expect(second.approval_request_id).not.toBe(first.approval_request_id);
    await act(f.checker, second.approval_request_id!, 'APPROVE');
    expect((await session(s.id)).status).toBe('CLOSED');
  }, 30000);

  it('07 database menolak lompatan status dan bukti palsu', async () => {
    const s = await open('5000.00');
    await expect(
      sql`UPDATE cash_sessions SET status='CLOSED',closed_at=now(),closed_by=cashier_id,actual_amount_cache=5000,variance_amount_cache=0 WHERE id=${s.id}::uuid`.execute(
        f.db,
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.db.transaction().execute(async (trx) => {
        await sql`UPDATE cash_sessions SET status='CLOSING',version_no=version_no+1,updated_by=cashier_id WHERE id=${s.id}::uuid`.execute(
          trx,
        );
        await sql`UPDATE cash_sessions SET status='CLOSED',version_no=version_no+1,closed_at=now(),closed_by=cashier_id,
              actual_amount_cache=5000,variance_amount_cache=0 WHERE id=${s.id}::uuid`.execute(trx);
      }),
    ).rejects.toMatchObject({ code: '23514' });
    expect((await session(s.id)).status).toBe('OPEN');
    await close(s.id, 1, '5000.00');
  }, 30000);

  it('08 pergerakan kas dari sumber tak dikenal menahan penutupan (CSH-CLOSE-03)', async () => {
    const s = await open('1000.00');
    await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,cash_session_id,
          movement_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.cashier.userId},${s.id}::uuid,
          'ADJUSTMENT',100,'manual',${randomUUID()})`.execute(f.db);
    const version = (await session(s.id)).version_no;
    await reject(() => close(s.id, version, '1100.00'), { code: 'DEPENDENCY_UNAVAILABLE' });
    expect((await session(s.id)).status).toBe('OPEN');
  }, 30000);
});
