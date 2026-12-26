import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { asOwner } from '../helpers/owner-direct.fixture.js';
import { salesOrderApprovalFixture } from '../helpers/sales-order-approval.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesCreditService } from '../../src/modules/sales/sales-credit.service.js';
import { SalesCreditOverrideAdapter } from '../../src/modules/sales/sales-credit.adapter.js';

// CRD-01b (Owner decisions 2026-11-22 CR-01..CR-03; BR-03.08..03.11, BR-05.05, BR-05.06): a credit
// pickup is confirmed only for a customer allowed credit, posted with due date = invoice date +
// term, and refused over the limit or with an invoice more than 7 days late unless the Pemeriksa
// approved a one-sale override. Disposable LOCAL024 database, same fixture as SIP-A posting.
describe.skipIf(!process.env.LOCAL024_RUN)('CRD-01b penjualan kredit di kasir', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesOrderApprovalFixture>>,
    inventory: InventoryPostingService,
    confirmer: SalesConfirmService,
    poster: SalesPostService,
    credit: SalesCreditService,
    reason: string;

  const customer = async (name: string, profile?: { limit: string; term: number }) => {
    const c = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input({ name }));
    if (profile)
      await sql`INSERT INTO customer_credit_profiles(id,company_id,customer_id,credit_limit,payment_term_days,
          credit_status,created_by,updated_by)
        VALUES(${randomUUID()},${f.company},${c.id}::uuid,${profile.limit}::numeric,${profile.term},'ACTIVE',
          ${f.actor.userId},${f.actor.userId})`.execute(f.db);
    return c;
  };
  const draft = async (customerId: string) => {
    const o = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ customer_id: customerId, settlement_intent: 'CREDIT' }),
      f.context,
    );
    const l = (
      await sql<{ sku_id: string; stock_location_id: string }>`SELECT sku_id,stock_location_id
        FROM sales_order_items WHERE company_id=${f.company} AND sales_order_id=${o.id}::uuid
        ORDER BY line_no LIMIT 1`.execute(f.db)
    ).rows[0]!;
    await inventory.post(f.actor, `credit-${randomUUID()}`, {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: l.stock_location_id,
      sku_id: l.sku_id,
      quantity: '5.0000',
      unit_cost: '7.000000',
      occurred_at: new Date().toISOString(),
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
    const total = (
      await sql<{ total: string }>`SELECT grand_total::text total FROM sales_orders
        WHERE id=${o.id}::uuid`.execute(f.db)
    ).rows[0]!.total;
    return { ...o, total };
  };
  const confirmed = async (customerId: string) => {
    const o = await draft(customerId);
    const c = (await confirmer.confirm(
      f.cashier,
      randomUUID(),
      o.id,
      { expected_version: 1 },
      f.context,
    )) as { version_no: number };
    return { ...o, version_no: c.version_no };
  };
  const post = (order: { id: string; version_no: number }) =>
    poster.post(
      f.cashier,
      randomUUID(),
      order.id,
      { expected_version: order.version_no },
      f.context,
    ) as Promise<{
      invoice: { id: string; invoice_date: string; due_date: string; payment_status: string };
    }>;
  const override = (order: { id: string; version_no: number }) =>
    credit.request(
      f.cashier,
      randomUUID(),
      order.id,
      { expected_version: order.version_no, reason_code_id: reason },
      f.context,
    ) as Promise<{ id: string; status: string; reasons: string[]; approval: { id: string } }>;
  const decide = (actor: typeof f.checker, requestId: string, action = 'APPROVE') =>
    f.actions.record(actor, requestId, randomUUID(), {
      action: action as 'APPROVE',
      expectedVersion: 1,
      ...(action === 'APPROVE' ? {} : { comment: 'Uji pengecualian ditolak' }),
    });
  const orderStatus = async (id: string) =>
    (
      await sql<{ status: string }>`SELECT status FROM sales_orders WHERE id=${id}::uuid`.execute(
        f.db,
      )
    ).rows[0]!.status;
  const addDays = (day: string, days: number) => {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesOrderApprovalFixture(pg.database);
    inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
    credit = new SalesCreditService(
      f.db,
      f.writer.access,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.requests,
    );
    new SalesCreditOverrideAdapter(f.registry, credit).onModuleInit();
    confirmer = new SalesConfirmService(
      f.db,
      f.writer.pricing,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      f.adapter,
      f.reservations,
      undefined,
      credit,
    );
    poster = new SalesPostService(
      f.db,
      f.writer.access,
      f.runtime,
      f.audit,
      f.outbox,
      f.idempotency,
      inventory,
      new DocumentNumberService(f.audit),
      credit,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
      WHERE code IN ('sales.order.post','sales.order.credit_override') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
      VALUES(${randomUUID()},${f.company},NULL,'SALES_INVOICE','DEMO-INV-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
      f.db,
    );
    reason = randomUUID();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${reason},${f.company},'sales.credit_override','PELANGGAN_LANGGANAN','Pelanggan langganan',${f.actor.userId})`.execute(
      f.db,
    );
    const policy = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${policy},${f.company},'sales','sales.order.credit_override','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
  }, 90000);
  afterAll(async () => {
    await pg?.close();
  });

  it('01 pelanggan tanpa profil kredit tidak bisa konfirmasi kredit (BR-05.05)', async () => {
    const c = await customer('Tanpa kredit');
    const o = await draft(c.id);
    await expect(
      confirmer.confirm(f.cashier, randomUUID(), o.id, { expected_version: 1 }, f.context),
    ).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION', ruleCode: 'BR-05.05' });
    expect(await orderStatus(o.id)).toBe('DRAFT');
  });

  it('02 dalam batas: faktur jatuh tempo = tanggal faktur + tempo, piutang tercatat', async () => {
    const c = await customer('Kontraktor tempo', { limit: '100000000', term: 14 });
    const o = await confirmed(c.id);
    const r = await post(o);
    expect(r.invoice.payment_status).toBe('UNPAID');
    expect(r.invoice.due_date).toBe(addDays(r.invoice.invoice_date, 14));
    const facts = (
      await sql<{
        due: string;
        ar_due: string;
        ar: string;
        witness: number;
      }>`SELECT i.due_date::text due,
          (SELECT due_date::text FROM receivable_ledger WHERE sales_invoice_id=i.id AND entry_type='INVOICE') ar_due,
          (SELECT sum(amount_delta)::text FROM receivable_ledger WHERE customer_id=${c.id}::uuid) ar,
          (SELECT count(*)::int FROM sales_credit_postings WHERE sales_invoice_id=i.id AND override_id IS NULL) witness
        FROM sales_invoices i WHERE i.id=${r.invoice.id}::uuid`.execute(f.db)
    ).rows[0]!;
    expect(facts).toEqual({
      due: r.invoice.due_date,
      ar_due: r.invoice.due_date,
      ar: o.total,
      witness: 1,
    });
    // No override is needed or accepted for a sale within its limit.
    const check = (await credit.check(f.cashier, o.id, f.context)) as { needs_override: boolean };
    expect(check.needs_override).toBe(false);
  });

  it('03 lewat batas: ditolak; Pemeriksa menyetujui pengecualian; posting jalan sekali', async () => {
    const c = await customer('Lewat batas', { limit: '1.00', term: 7 });
    const o = await confirmed(c.id);
    await expect(post(o)).rejects.toMatchObject({
      code: 'CREDIT_LIMIT_EXCEEDED',
      ruleCode: 'BR-03.09',
    });
    expect(await orderStatus(o.id)).toBe('CONFIRMED');
    const check = (await credit.check(f.cashier, o.id, f.context)) as {
      needs_override: boolean;
      reasons: string[];
    };
    expect(check).toMatchObject({ needs_override: true, reasons: ['OVER_LIMIT'] });
    const r = await override(o);
    expect(r).toMatchObject({ status: 'REQUESTED', reasons: ['OVER_LIMIT'] });
    // Still refused while waiting; the requesting cashier cannot approve it.
    await expect(post(o)).rejects.toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });
    await expect(decide(f.cashier, r.approval.id)).rejects.toBeTruthy();
    await expect(override(o)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await decide(f.checker, r.approval.id);
    const row = (
      await sql<{
        status: string;
        approved_by: string;
        expires: boolean;
      }>`SELECT status,approved_by,
          expires_at>clock_timestamp() expires FROM sales_credit_overrides WHERE id=${r.id}::uuid`.execute(
        f.db,
      )
    ).rows[0]!;
    expect(row).toEqual({ status: 'APPROVED', approved_by: f.checker.userId, expires: true });
    const posted = await post(o);
    expect(posted.invoice.due_date).toBe(addDays(posted.invoice.invoice_date, 7));
    const used = (
      await sql<{ status: string; witness: string }>`SELECT o.status,
          (SELECT override_id::text FROM sales_credit_postings WHERE sales_order_id=${o.id}::uuid) witness
        FROM sales_credit_overrides o WHERE o.id=${r.id}::uuid`.execute(f.db)
    ).rows[0]!;
    expect(used).toEqual({ status: 'USED', witness: r.id });
    const event = await sql<{ n: number }>`SELECT count(*)::int n FROM outbox_events
      WHERE company_id=${f.company} AND event_type='credit_override.approved' AND aggregate_id=${o.id}::uuid`.execute(
      f.db,
    );
    expect(event.rows[0]!.n).toBe(1);
  });

  it('04 ditolak Pemeriksa: penjualan tetap; pengajuan baru boleh dibuat', async () => {
    const c = await customer('Ditolak', { limit: '1.00', term: 7 });
    const o = await confirmed(c.id);
    const first = await override(o);
    await decide(f.checker, first.approval.id, 'REJECT');
    await expect(post(o)).rejects.toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });
    const second = await override(o);
    expect(second.id).not.toBe(first.id);
    const rows = await sql<{ status: string }>`SELECT status FROM sales_credit_overrides
      WHERE sales_order_id=${o.id}::uuid ORDER BY requested_at`.execute(f.db);
    expect(rows.rows.map((x) => x.status)).toEqual(['LAPSED', 'REQUESTED']);
  });

  it('05 faktur telat lebih dari 7 hari memblokir kredit baru (BR-03.10)', async () => {
    const c = await customer('Telat bayar', { limit: '100000000', term: 7 });
    const old = await confirmed(c.id);
    const late = await post(old);
    // Disposable database only: move the first invoice 30 days back (owner may disable own triggers).
    await f.db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE sales_invoices DISABLE TRIGGER USER`.execute(trx);
      await sql`UPDATE sales_invoices SET invoice_date=current_date-37,due_date=current_date-30
        WHERE id=${late.invoice.id}::uuid`.execute(trx);
      await sql`ALTER TABLE sales_invoices ENABLE TRIGGER USER`.execute(trx);
    });
    const o = await confirmed(c.id);
    await expect(post(o)).rejects.toMatchObject({
      code: 'CREDIT_LIMIT_EXCEEDED',
      ruleCode: 'BR-03.10',
    });
    const r = await override(o);
    expect(r.reasons).toEqual(['OVERDUE']);
    await decide(f.checker, r.approval.id);
    await expect(post(o)).resolves.toMatchObject({ invoice: { payment_status: 'UNPAID' } });
  });

  it('06 dua penjualan bersamaan tidak bisa memakai batas yang sama', async () => {
    const c = await customer('Bersamaan', { limit: '1.00', term: 7 });
    const a = await draft(c.id);
    const total = Number(a.total);
    await sql`UPDATE customer_credit_profiles SET credit_limit=${(total * 1.5).toFixed(2)}::numeric,
        version_no=version_no+1,updated_by=${f.actor.userId} WHERE customer_id=${c.id}::uuid`.execute(
      f.db,
    );
    const ca = (await confirmer.confirm(
      f.cashier,
      randomUUID(),
      a.id,
      { expected_version: 1 },
      f.context,
    )) as { version_no: number };
    const b = await confirmed(c.id);
    const results = await Promise.allSettled([
      post({ id: a.id, version_no: ca.version_no }),
      post(b),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });
  });

  it('06b OWNER-DIRECT-01 Pemilik memberlakukan pengecualian kreditnya sendiri dengan alasan', async () => {
    const c = await customer('Langganan Pemilik', { limit: '1', term: 14 });
    const r = await override(await confirmed(c.id));
    const mine = (comment?: string) =>
      f.actions.record(f.cashier, r.approval.id, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
        ...(comment ? { comment } : {}),
      });
    await expect(mine('Coba')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await asOwner(
      f.db,
      { company: f.company, user: f.cashier.userId, approverRole: f.checkerRole },
      async () => {
        await mine('Langganan lama, saya yang tanggung');
      },
    );
    const row = (
      await sql<{ status: string; approved_by: string }>`SELECT status,approved_by
        FROM sales_credit_overrides WHERE id=${r.id}::uuid`.execute(f.db)
    ).rows[0]!;
    expect(row).toEqual({ status: 'APPROVED', approved_by: f.cashier.userId });
  }, 30000);

  it('07 database menolak kredit tanpa saksi dan perubahan riwayat', async () => {
    const c = await customer('Jalan pintas', { limit: '100000000', term: 14 });
    const o = await confirmed(c.id);
    // Posting a CREDIT order without the credit witness is refused by the header guard.
    await expect(
      sql`UPDATE sales_orders SET status='POSTED',version_no=version_no+1,posted_at=now(),
          posted_by=${f.cashier.userId} WHERE id=${o.id}::uuid`.execute(f.db),
    ).rejects.toMatchObject({ code: '23514' });
    for (const statement of [
      sql`UPDATE sales_credit_postings SET due_date=due_date+1 WHERE company_id=${f.company}`,
      sql`DELETE FROM sales_credit_postings WHERE company_id=${f.company}`,
      sql`DELETE FROM sales_credit_overrides WHERE company_id=${f.company}`,
      sql`UPDATE sales_credit_overrides SET status='APPROVED',version_no=version_no+1,approved_at=now(),
          approved_by=${f.checker.userId},expires_at=now()+interval '1 hour'
        WHERE company_id=${f.company} AND status='REQUESTED'`,
    ])
      await expect(statement.execute(f.db)).rejects.toMatchObject({ code: '23514' });
  });
});
