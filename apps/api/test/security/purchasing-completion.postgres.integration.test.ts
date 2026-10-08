import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';
import { SkuReceiptPolicyService } from '../../src/modules/purchasing/sku-receipt-policy.service.js';
import { PurchasingReadService } from '../../src/modules/purchasing/purchasing-read.service.js';
import type { PurchasingRecord } from '../../src/modules/purchasing/purchasing-kernel.service.js';

describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'F4 completion / owner F4-DEC-009A native invariants',
  () => {
    let db: Database, f: PurchasingFixture, pool: ReturnType<typeof createPool>;
    beforeAll(() => {
      if (!process.env.DATABASE_URL)
        throw new Error('Explicit migrated isolated PostgreSQL target required');
      pool = createPool(process.env.DATABASE_URL);
      db = createDatabase(pool);
    });
    beforeEach(async () => {
      f = await purchasingFixture(pool, db);
      await f.q(
        "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code LIKE 'master.sku_receipt_policy.%'",
        [f.company, f.makerRole, f.maker.userId],
      );
    }, 60_000);
    afterAll(async () => {
      await db?.destroy();
    });
    const line = (row: PurchasingRecord) => (row.lines as PurchasingRecord[])[0]!;
    async function draftReceipt() {
      const po = await f.order();
      const draft = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['10']));
      return { po, draft, sku: line(po).sku_id };
    }
    async function counts(id: string) {
      return (
        await f.q(
          'SELECT (SELECT count(*) FROM inventory_postings WHERE company_id=$1)::int AS postings,(SELECT count(*) FROM goods_receipt_policy_evidence WHERE company_id=$1)::int AS policies,(SELECT status FROM goods_receipts WHERE id=$2) AS status',
          [f.company, id],
        )
      ).rows[0]!;
    }
    const invoiceInput = (
      po: PurchasingRecord,
      gr: PurchasingRecord,
      qty = '10',
      price = '10',
    ) => ({
      supplier_id: f.supplier,
      purchase_order_id: po.id as string,
      branch_id: f.branch,
      supplier_invoice_no: randomUUID(),
      invoice_date: '2026-10-08',
      due_date: '2026-10-08',
      lines: [
        {
          goods_receipt_item_id: line(gr).id as string,
          qty_base: qty,
          unit_price: price,
          tax_amount: '0',
          description: 'F4 exact commercial regression',
        },
      ],
    });

    it.each(['missing', 'inactive', 'expired', 'future', 'wrong-SKU'] as const)(
      'posting fails closed for %s policy',
      async (state) => {
        const { draft, sku } = await draftReceipt();
        if (state === 'missing' || state === 'wrong-SKU') {
          await f.q('DELETE FROM sku_receipt_policies WHERE company_id=$1 AND sku_id=$2', [
            f.company,
            sku,
          ]);
          if (state === 'wrong-SKU') await f.draftOrder();
        } else if (state === 'inactive')
          await f.q(
            'UPDATE sku_receipt_policies SET active=false WHERE company_id=$1 AND sku_id=$2',
            [f.company, sku],
          );
        else if (state === 'expired')
          await f.q(
            "UPDATE sku_receipt_policies SET effective_to=now()-interval '1 minute' WHERE company_id=$1 AND sku_id=$2",
            [f.company, sku],
          );
        else
          await f.q(
            "UPDATE sku_receipt_policies SET effective_from=now()+interval '1 day' WHERE company_id=$1 AND sku_id=$2",
            [f.company, sku],
          );
        await expect(
          f.receipts.post(f.maker, draft.id as string, randomUUID(), 1),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        expect(await counts(draft.id as string)).toEqual({
          postings: 0,
          policies: 0,
          status: 'DRAFT',
        });
      },
    );
    it.each(['batch_required', 'expiry_required'] as const)(
      'required %s is revalidated at posting, not draft save',
      async (field) => {
        const { draft, sku } = await draftReceipt();
        await f.q(
          `UPDATE sku_receipt_policies SET ${field}=true WHERE company_id=$1 AND sku_id=$2`,
          [f.company, sku],
        );
        await expect(
          f.receipts.post(f.maker, draft.id as string, randomUUID(), 1),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
        expect(await counts(draft.id as string)).toEqual({
          postings: 0,
          policies: 0,
          status: 'DRAFT',
        });
      },
    );
    it('explicit false/false is valid, frozen once, and replay survives later policy change', async () => {
      const { draft, sku } = await draftReceipt(),
        key = randomUUID(),
        first = await f.receipts.post(f.maker, draft.id as string, key, 1);
      await f.q(
        'UPDATE sku_receipt_policies SET batch_required=true,version_no=version_no+1 WHERE company_id=$1 AND sku_id=$2',
        [f.company, sku],
      );
      expect(await f.receipts.post(f.maker, draft.id as string, key, 1)).toEqual(first);
      expect(await counts(draft.id as string)).toEqual({
        postings: 1,
        policies: 1,
        status: 'POSTED',
      });
      const evidence = (
        await f.q(
          'SELECT policy_version_no,batch_required,expiry_required FROM goods_receipt_policy_evidence WHERE company_id=$1',
          [f.company],
        )
      ).rows;
      expect(evidence).toEqual([
        { policy_version_no: 1, batch_required: false, expiry_required: false },
      ]);
      await expect(
        f.q('UPDATE goods_receipt_policy_evidence SET batch_required=true WHERE company_id=$1', [
          f.company,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      const events = await f.q(
        "SELECT event_type FROM outbox_events WHERE company_id=$1 AND aggregate_id=$2 AND event_type IN ('purchase.receipt.posted','purchase.goods_receipt.posted')",
        [f.company, draft.id],
      );
      expect(events.rows).toEqual([{ event_type: 'purchase.goods_receipt.posted' }]);
    });
    it('required metadata posts but physical reversal remains fail closed without batch allocation', async () => {
      const po = await f.order(),
        input = f.receiptInput(po, ['10']);
      input.lines[0]!.batch_no = 'F4-EXPLICIT-BATCH';
      input.lines[0]!.expiry_date = '2030-01-01';
      await f.q(
        'UPDATE sku_receipt_policies SET batch_required=true,expiry_required=true WHERE company_id=$1',
        [f.company],
      );
      const draft = await f.receipts.create(f.maker, randomUUID(), input);
      await f.receipts.post(f.maker, draft.id as string, randomUUID(), 1);
      const gr = await f.receipts.detail(f.maker, draft.id as string);
      const proposal = await f.reverse(gr, ['1']);
      await expect(
        f.approve((proposal.approval as PurchasingRecord).id as string),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      expect(await f.effect(gr)).toBe('10.0000');
    });
    it('policy overlap fails closed in service and database, adjacent periods are valid', async () => {
      const po = await f.draftOrder(),
        sku = line(po).sku_id as string,
        service = new SkuReceiptPolicyService(f.kernel);
      await expect(
        service.save(f.maker, sku, randomUUID(), {
          batch_required: false,
          expiry_required: false,
          effective_from: new Date().toISOString(),
          effective_to: null,
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        f.q(
          'INSERT INTO sku_receipt_policies(id,company_id,sku_id,batch_required,expiry_required,effective_from,created_by) VALUES($1,$2,$3,false,false,now(),$4)',
          [randomUUID(), f.company, sku, f.maker.userId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await f.q('DELETE FROM sku_receipt_policies WHERE company_id=$1', [f.company]);
      await service.save(f.maker, sku, randomUUID(), {
        batch_required: false,
        expiry_required: false,
        effective_from: '2020-01-01T00:00:00Z',
        effective_to: '2021-01-01T00:00:00Z',
      });
      await service.save(f.maker, sku, randomUUID(), {
        batch_required: true,
        expiry_required: false,
        effective_from: '2021-01-01T00:00:00Z',
        effective_to: null,
      });
      expect((await service.list(f.maker, sku)).items).toHaveLength(2);
    });
    it('policy concurrent overlap commits one; replay has one evidence and no revocation', async () => {
      const po = await f.draftOrder(),
        sku = line(po).sku_id as string,
        service = new SkuReceiptPolicyService(f.kernel);
      await f.q('DELETE FROM sku_receipt_policies WHERE company_id=$1', [f.company]);
      const input = {
          batch_required: false,
          expiry_required: false,
          effective_from: '2020-01-01T00:00:00Z',
          effective_to: null,
        },
        key = randomUUID();
      const results = await Promise.allSettled([
        service.save(f.maker, sku, key, input),
        service.save(f.maker, sku, randomUUID(), input),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const winner = results[0];
      if (winner?.status === 'fulfilled')
        expect(await service.save(f.maker, sku, key, input)).toEqual(winner.value);
      expect(
        (
          await f.q('SELECT count(*)::int AS n FROM sku_receipt_policies WHERE company_id=$1', [
            f.company,
          ])
        ).rows[0].n,
      ).toBe(1);
      expect(
        (
          await f.q(
            "SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='master.sku_receipt_policy.created'",
            [f.company],
          )
        ).rows[0]!.n,
      ).toBe(1);
      expect(
        (await f.q('SELECT status FROM user_sessions WHERE id=$1', [f.maker.sessionId])).rows[0]!
          .status,
      ).toBe('ACTIVE');
    });
    it('policy outbox failure rolls back configuration and audit', async () => {
      const po = await f.draftOrder(),
        sku = line(po).sku_id as string;
      await f.q('DELETE FROM sku_receipt_policies WHERE company_id=$1', [f.company]);
      const spy = vi
        .spyOn(f.kernel.outbox, 'append')
        .mockRejectedValueOnce(new Error('policy evidence failure'));
      try {
        await expect(
          new SkuReceiptPolicyService(f.kernel).save(f.maker, sku, randomUUID(), {
            batch_required: false,
            expiry_required: false,
            effective_from: '2020-01-01T00:00:00Z',
            effective_to: null,
          }),
        ).rejects.toThrow('policy evidence failure');
      } finally {
        spy.mockRestore();
      }
      expect(
        (
          await f.q('SELECT count(*)::int AS n FROM sku_receipt_policies WHERE company_id=$1', [
            f.company,
          ])
        ).rows[0]!.n,
      ).toBe(0);
      expect(
        (
          await f.q(
            "SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='master.sku_receipt_policy.created'",
            [f.company],
          )
        ).rows[0]!.n,
      ).toBe(0);
    });
    it('policy scope DENY, checker without master permission, and wrong tenant SKU cannot configure', async () => {
      const po = await f.draftOrder(),
        sku = line(po).sku_id as string,
        service = new SkuReceiptPolicyService(f.kernel);
      await expect(service.list(f.checker, sku)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(service.list(f.maker, randomUUID())).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
      await f.q(
        "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'COMPANY',$1,'DENY',$2)",
        [f.company, f.maker.userId],
      );
      await expect(service.list(f.maker, sku)).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    });
    it.each(['submit', 'activate'] as const)(
      'supplier deactivation after draft blocks %s atomically',
      async (boundary) => {
        const po = await f.draftOrder();
        const submitted =
          boundary === 'activate'
            ? await f.orders.submit(f.maker, po.id as string, randomUUID(), 1)
            : null;
        await f.q('UPDATE suppliers SET active=false WHERE id=$1', [f.supplier]);
        if (submitted)
          await expect(
            f.approve((submitted.approval as PurchasingRecord).id as string),
          ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        else
          await expect(
            f.orders.submit(f.maker, po.id as string, randomUUID(), 1),
          ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        expect((await f.orders.detail(f.maker, po.id as string)).status).toBe(
          submitted ? 'REQUESTED' : 'DRAFT',
        );
      },
    );
    it('purchase precision and active SKU/UOM are revalidated before activation', async () => {
      const po = await f.draftOrder(['1.125']),
        submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1);
      await f.q('UPDATE units SET decimal_scale=0,version_no=version_no+1 WHERE company_id=$1', [
        f.company,
      ]);
      await expect(
        f.approve((submitted.approval as PurchasingRecord).id as string),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await f.q(
        'UPDATE product_skus SET active=false,version_no=version_no+1 WHERE company_id=$1',
        [f.company],
      );
      await expect(
        f.approve((submitted.approval as PurchasingRecord).id as string),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    });
    it('expired cancellation commits only EXPIRED; retry then withdraws without a fake CANCEL action', async () => {
      const po = await f.draftOrder(),
        submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1),
        request = (submitted.approval as PurchasingRecord).id as string,
        key = randomUUID();
      // Build a due request as isolated fixture data; never rewrite immutable expiry.
      await f.approve(request, 'REJECT');
      const due = randomUUID();
      await f.q(
        `INSERT INTO approval_requests SELECT (jsonb_populate_record(NULL::approval_requests,to_jsonb(r) || jsonb_build_object('id',$1::uuid,'document_no',$1::text,'status','PENDING','version_no',1,'decision_at',NULL,'current_approver_role_id',$3::uuid,'subject_version_no',r.subject_version_no+1,'requested_at',now()-interval '2 minutes','step_started_at',now()-interval '2 minutes','expires_at',now()-interval '1 minute'))).* FROM approval_requests r WHERE id=$2`,
        [due, request, f.checkerRole],
      );
      await f.q(
        'UPDATE purchase_orders SET approval_request_id=$1,version_no=version_no+1 WHERE id=$2',
        [due, po.id],
      );
      submitted.version_no = (submitted.version_no as number) + 1;
      (submitted.approval as PurchasingRecord).id = due;
      await expect(
        f.orders.cancel(
          f.maker,
          po.id as string,
          key,
          submitted.version_no,
          'Withdraw expired proposal',
        ),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(
        (await f.q('SELECT status,version_no FROM approval_requests WHERE id=$1', [due])).rows[0]!,
      ).toMatchObject({ status: 'EXPIRED', version_no: 2 });
      expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('REQUESTED');
      expect(
        (
          await f.q(
            'SELECT count(*)::int AS n FROM approval_actions WHERE approval_request_id=$1',
            [due],
          )
        ).rows[0]!.n,
      ).toBe(0);
      await f.orders.cancel(
        f.maker,
        po.id as string,
        key,
        submitted.version_no,
        'Withdraw expired proposal',
      );
      expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('CANCELLED');
    });
    it('immutable PO/GR parent reparent attacks fail using original identity', async () => {
      const po = await f.order(),
        draft = await f.draftOrder();
      await expect(
        f.q('UPDATE purchase_order_items SET purchase_order_id=$1,line_no=2 WHERE id=$2', [
          draft.id,
          line(po).id,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      const gr = await f.receive(po, ['1']),
        other = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['1']));
      await expect(
        f.q('UPDATE goods_receipt_items SET goods_receipt_id=$1,line_no=2 WHERE id=$2', [
          other.id,
          line(gr).id,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
    });
    it('invoice warehouse DENY filters list and rejects detail without hiding company checks', async () => {
      const po = await f.order(),
        gr = await f.receive(po, ['10']),
        invoice = await f.invoices.create(f.maker, randomUUID(), invoiceInput(po, gr));
      await f.q(
        "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'WAREHOUSE',$3,'DENY',$2)",
        [f.company, f.maker.userId, f.warehouse],
      );
      await expect(f.invoices.detail(f.maker, invoice.id as string)).rejects.toMatchObject({
        code: 'SCOPE_FORBIDDEN',
      });
      expect(
        (await new PurchasingReadService(f.kernel).list(f.maker, 'invoices', { page_size: 25 }))
          .items,
      ).toEqual([]);
    });
    it('reason notes and attachments are not replaced by arbitrary references', async () => {
      await f.q('UPDATE reason_codes SET requires_note=true,requires_attachment=true WHERE id=$1', [
        f.reason,
      ]);
      await expect(
        db.transaction().execute((trx) => f.kernel.reason(trx, f.maker, f.reason)),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        db.transaction().execute((trx) => f.kernel.reason(trx, f.maker, f.reason, 'note')),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        db
          .transaction()
          .execute((trx) =>
            f.kernel.reason(trx, f.maker, f.reason, 'note', 'https://unverified.invalid'),
          ),
      ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    });
    it('invoice cumulative reservations serialize concurrent quantity and expose version', async () => {
      const po = await f.order(),
        gr = await f.receive(po, ['10']);
      const results = await Promise.allSettled([
        f.invoices.create(f.maker, randomUUID(), invoiceInput(po, gr, '6')),
        f.invoices.create(f.maker, randomUUID(), invoiceInput(po, gr, '6')),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const remaining = await f.invoices.create(f.maker, randomUUID(), invoiceInput(po, gr, '4'));
      expect(remaining).toMatchObject({ version_no: 1, match_status: 'MATCHED' });
      await expect(
        f.invoices.create(f.maker, randomUUID(), invoiceInput(po, gr, '1')),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await f.effect(gr)).toBe('10.0000');
    });
    it('discounted PO verifies commercial net rather than falsely matching gross price', async () => {
      const po = await f.draftOrder();
      await f.q(
        'UPDATE purchase_order_items SET discount_amount=10,line_total=90 WHERE purchase_order_id=$1',
        [po.id],
      );
      await f.q('UPDATE purchase_orders SET discount_total=10,grand_total=90 WHERE id=$1', [po.id]);
      const submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1);
      await f.approve((submitted.approval as PurchasingRecord).id as string);
      const approved = await f.orders.detail(f.maker, po.id as string),
        gr = await f.receive(approved, ['10']);
      expect(
        (await f.invoices.create(f.maker, randomUUID(), invoiceInput(approved, gr, '5', '10')))
          .match_status,
      ).toBe('MISMATCH');
      expect(
        (await f.invoices.create(f.maker, randomUUID(), invoiceInput(approved, gr, '5', '9')))
          .match_status,
      ).toBe('MATCHED');
    });
    it('numbering rollover and successor configuration cannot reuse historic counters', async () => {
      const seq = (
        await f.q(
          "SELECT id FROM document_sequences WHERE company_id=$1 AND document_type='PURCHASE_ORDER'",
          [f.company],
        )
      ).rows[0]!.id;
      await f.q(
        "UPDATE document_sequences SET prefix_template='F4-{PERIOD}-{SEQ}',period_pattern='YYYY',reset_policy='YEARLY' WHERE id=$1",
        [seq],
      );
      await f.q(
        "INSERT INTO document_sequence_periods(company_id,sequence_id,period_key,last_value) VALUES($1,$2,'1999',900)",
        [f.company, seq],
      );
      const first = await db
        .transaction()
        .execute((trx) =>
          f.numbers.allocate(trx, f.maker, f.branch, 'PURCHASE_ORDER', randomUUID()),
        );
      expect(first).toMatch(/-1$/u);
      await expect(
        f.q("UPDATE document_sequences SET prefix_template='REWRITE-{PERIOD}-{SEQ}' WHERE id=$1", [
          seq,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await f.q('UPDATE document_sequences SET active=false WHERE id=$1', [seq]);
      await f.q(
        "INSERT INTO document_sequences(id,company_id,document_type,prefix_template,period_pattern,reset_policy,effective_from,created_by) VALUES($1,$2,'PURCHASE_ORDER','F4-{PERIOD}-{SEQ}','YYYY','YEARLY',now()-interval '1 day',$3)",
        [randomUUID(), f.company, f.maker.userId],
      );
      expect(
        await db
          .transaction()
          .execute((trx) =>
            f.numbers.allocate(trx, f.maker, f.branch, 'PURCHASE_ORDER', randomUUID()),
          ),
      ).toMatch(/-2$/u);
    });
    it('multi-step RETURN projects once, resubmit creates a fresh immutable request', async () => {
      const policy = (
        await f.q(
          "SELECT id FROM approval_policies WHERE company_id=$1 AND action_code='purchase.order.approve'",
          [f.company],
        )
      ).rows[0]!.id;
      await f.q(
        'INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES($1,$2,$3,2,$4,1,false,$5)',
        [randomUUID(), f.company, policy, f.checkerRole, f.maker.userId],
      );
      const po = await f.draftOrder(),
        submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1),
        request = (submitted.approval as PurchasingRecord).id as string;
      const first = await f.approve(request);
      expect(first.approval).toMatchObject({
        status: 'IN_REVIEW',
        current_step_no: 2,
        version_no: 2,
      });
      expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('REQUESTED');
      await f.actions.record(f.checker, request, randomUUID(), {
        action: 'RETURN',
        expectedVersion: 2,
        comment: 'Revise commercial draft',
      });
      const returned = await f.orders.detail(f.maker, po.id as string);
      expect(returned.status).toBe('RETURNED');
      const resubmitted = await f.orders.submit(
        f.maker,
        po.id as string,
        randomUUID(),
        returned.version_no as number,
      );
      expect((resubmitted.approval as PurchasingRecord).id).not.toBe(request);
      expect(
        (await f.q('SELECT status FROM approval_requests WHERE id=$1', [request])).rows[0]!.status,
      ).toBe('RETURNED');
    });
    it('domain cancellation after step advancement rolls back with failed outbox', async () => {
      const policy = (
        await f.q(
          "SELECT id FROM approval_policies WHERE company_id=$1 AND action_code='purchase.order.approve'",
          [f.company],
        )
      ).rows[0]!.id;
      await f.q(
        'INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES($1,$2,$3,2,$4,1,false,$5)',
        [randomUUID(), f.company, policy, f.checkerRole, f.maker.userId],
      );
      const po = await f.draftOrder(),
        submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1),
        request = (submitted.approval as PurchasingRecord).id as string;
      await f.approve(request);
      const spy = vi
        .spyOn(f.kernel.outbox, 'append')
        .mockRejectedValueOnce(new Error('cancel evidence failure'));
      try {
        await expect(
          f.orders.cancel(
            f.maker,
            po.id as string,
            randomUUID(),
            submitted.version_no as number,
            'Withdraw pending second step',
          ),
        ).rejects.toThrow('cancel evidence failure');
      } finally {
        spy.mockRestore();
      }
      expect(
        (
          await f.q('SELECT status,version_no,current_step_no FROM approval_requests WHERE id=$1', [
            request,
          ])
        ).rows[0]!,
      ).toMatchObject({ status: 'IN_REVIEW', version_no: 2, current_step_no: 2 });
      expect((await f.orders.detail(f.maker, po.id as string)).status).toBe('REQUESTED');
      await f.orders.cancel(
        f.maker,
        po.id as string,
        randomUUID(),
        submitted.version_no as number,
        'Withdraw pending second step',
      );
      expect(
        (
          await f.q(
            "SELECT step_no,request_version_before,request_version_after FROM approval_actions WHERE approval_request_id=$1 AND action='CANCEL'",
            [request],
          )
        ).rows[0]!,
      ).toMatchObject({ step_no: 2, request_version_before: 2, request_version_after: 3 });
    });
    it('commercial tax is verified independently from net and total equality', async () => {
      await f.q(
        "INSERT INTO purchasing_configurations(id,company_id,config_key,value_json,effective_from,created_by) VALUES($1,$2,'TAX',$3::jsonb,now()-interval '1 day',$4)",
        [randomUUID(), f.company, JSON.stringify({ mode: 'EXPLICIT_AMOUNT' }), f.maker.userId],
      );
      const po = await f.draftOrder();
      await f.q(
        'UPDATE purchase_order_items SET tax_amount=10,line_total=110 WHERE purchase_order_id=$1',
        [po.id],
      );
      await f.q('UPDATE purchase_orders SET tax_total=10,grand_total=110 WHERE id=$1', [po.id]);
      const submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1);
      await f.approve((submitted.approval as PurchasingRecord).id as string);
      const approved = await f.orders.detail(f.maker, po.id as string),
        gr = await f.receive(approved, ['10']);
      const correct = invoiceInput(approved, gr, '5');
      correct.lines[0]!.tax_amount = '5';
      expect((await f.invoices.create(f.maker, randomUUID(), correct)).match_status).toBe(
        'MATCHED',
      );
      const wrong = invoiceInput(approved, gr, '5', '11');
      expect((await f.invoices.create(f.maker, randomUUID(), wrong)).match_status).toBe('MISMATCH');
    });
    it('unconfigured fractional commercial allocation is MISMATCH rather than invented rounding', async () => {
      const po = await f.draftOrder();
      await f.q(
        'UPDATE purchase_order_items SET discount_amount=0.01,line_total=99.99 WHERE purchase_order_id=$1',
        [po.id],
      );
      await f.q('UPDATE purchase_orders SET discount_total=0.01,grand_total=99.99 WHERE id=$1', [
        po.id,
      ]);
      const submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1);
      await f.approve((submitted.approval as PurchasingRecord).id as string);
      const approved = await f.orders.detail(f.maker, po.id as string),
        gr = await f.receive(approved, ['10']);
      const result = await f.invoices.create(
        f.maker,
        randomUUID(),
        invoiceInput(approved, gr, '3'),
      );
      expect(result.match_status).toBe('MISMATCH');
      expect((result.match_facts_json as PurchasingRecord[])[0]).toMatchObject({
        commercial_verified: false,
        commercial_snapshot: { verification: 'ROUNDING_CONFIG_REQUIRED' },
      });
    });
    it('invoice evidence failure rolls back reservation, audit and idempotency without stock mutation', async () => {
      const po = await f.order(),
        gr = await f.receive(po, ['10']),
        input = invoiceInput(po, gr),
        key = randomUUID(),
        spy = vi
          .spyOn(f.kernel.outbox, 'append')
          .mockRejectedValueOnce(new Error('invoice rollback'));
      try {
        await expect(f.invoices.create(f.maker, key, input)).rejects.toThrow('invoice rollback');
      } finally {
        spy.mockRestore();
      }
      expect(
        (
          await f.q('SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id=$1', [
            f.company,
          ])
        ).rows[0]!.n,
      ).toBe(0);
      expect(
        (
          await f.q(
            "SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND action='payable.invoice.drafted'",
            [f.company],
          )
        ).rows[0]!.n,
      ).toBe(0);
      expect((await f.invoices.create(f.maker, key, input)).match_status).toBe('MATCHED');
      expect(await f.effect(gr)).toBe('10.0000');
    });
    it('warehouse-only ALLOW authorizes all linked invoice contexts and warehouse DENY still wins', async () => {
      const po = await f.order(),
        gr = await f.receive(po, ['10']);
      await f.q('DELETE FROM user_scopes WHERE company_id=$1 AND user_id=$2', [
        f.company,
        f.maker.userId,
      ]);
      await f.q(
        "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'WAREHOUSE',$3,'ALLOW',$2)",
        [f.company, f.maker.userId, f.warehouse],
      );
      const input = invoiceInput(po, gr),
        key = randomUUID(),
        invoice = await f.invoices.create(f.maker, key, input);
      expect((await f.invoices.detail(f.maker, invoice.id as string)).id).toBe(invoice.id);
      expect(
        (
          await new PurchasingReadService(f.kernel).list(f.maker, 'invoices', {
            page_size: 25,
            warehouse_id: f.warehouse,
          })
        ).items,
      ).toHaveLength(1);
      await f.q(
        "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'WAREHOUSE',$3,'DENY',$2)",
        [f.company, f.maker.userId, f.warehouse],
      );
      await expect(f.invoices.detail(f.maker, invoice.id as string)).rejects.toMatchObject({
        code: 'SCOPE_FORBIDDEN',
      });
      await expect(f.invoices.create(f.maker, key, input)).rejects.toMatchObject({
        code: 'SCOPE_FORBIDDEN',
      });
    });

    it('native receipt policy evidence cannot claim another SKU policy', async () => {
      const { draft } = await draftReceipt();
      await f.draftOrder();
      const receiptLine = (
        await f.q('SELECT id,sku_id FROM goods_receipt_items WHERE goods_receipt_id=$1', [draft.id])
      ).rows[0]!;
      await expect(
        f.q(
          'INSERT INTO goods_receipt_policy_evidence(id,company_id,goods_receipt_item_id,policy_id,policy_version_no,batch_required,expiry_required,effective_from,effective_to,evaluated_at,created_by) SELECT $1,p.company_id,$2,p.id,p.version_no,p.batch_required,p.expiry_required,p.effective_from,p.effective_to,clock_timestamp(),$3 FROM sku_receipt_policies p WHERE p.company_id=$4 AND p.sku_id<>$5 LIMIT 1',
          [randomUUID(), receiptLine.id, f.maker.userId, f.company, receiptLine.sku_id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await counts(draft.id as string)).toEqual({
        postings: 0,
        policies: 0,
        status: 'DRAFT',
      });
    });
    it('receipt purchase/base precision is enforced at save and again at posting', async () => {
      const po = await f.order(),
        input = f.receiptInput(po, ['1.5']);
      await f.q('UPDATE units SET decimal_scale=0,version_no=version_no+1 WHERE company_id=$1', [
        f.company,
      ]);
      await expect(f.receipts.create(f.maker, randomUUID(), input)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await f.q('UPDATE units SET decimal_scale=4,version_no=version_no+1 WHERE company_id=$1', [
        f.company,
      ]);
      const draft = await f.receipts.create(f.maker, randomUUID(), input);
      await f.q('UPDATE units SET decimal_scale=0,version_no=version_no+1 WHERE company_id=$1', [
        f.company,
      ]);
      await expect(
        f.receipts.post(f.maker, draft.id as string, randomUUID(), 1),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(await counts(draft.id as string)).toEqual({
        postings: 0,
        policies: 0,
        status: 'DRAFT',
      });
    });
    it('canonical session epoch mismatch rejects maker and checker without weakening current-session checks', async () => {
      const draft = await f.draftOrder();
      await expect(
        f.orders.submit({ ...f.maker, securityEpoch: 2 }, draft.id as string, randomUUID(), 1),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
      const submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1);
      const request = (submitted.approval as PurchasingRecord).id as string;
      await expect(
        f.actions.record({ ...f.checker, securityEpoch: 2 }, request, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
      expect(
        (
          await f.q(
            'SELECT count(*)::int AS n FROM approval_actions WHERE approval_request_id=$1',
            [request],
          )
        ).rows[0]!.n,
      ).toBe(0);
      await f.approve(request);
      expect((await f.orders.detail(f.maker, draft.id as string)).status).toBe('APPROVED');
    });
    it('simultaneous PO submissions commit one immutable request and no stock', async () => {
      const draft = await f.draftOrder();
      const outcomes = await Promise.allSettled([
        f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
        f.orders.submit(f.maker, draft.id as string, randomUUID(), 1),
      ]);
      expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'VERSION_CONFLICT' },
      });
      expect(
        (
          await f.q(
            'SELECT count(*)::int AS n FROM approval_requests WHERE company_id=$1 AND subject_id=$2',
            [f.company, draft.id],
          )
        ).rows[0]!.n,
      ).toBe(1);
      expect(
        (
          await f.q('SELECT count(*)::int AS n FROM inventory_postings WHERE company_id=$1', [
            f.company,
          ])
        ).rows[0]!.n,
      ).toBe(0);
    });
    it('duplicate concurrent approval replays one action and one activation', async () => {
      const draft = await f.draftOrder();
      const submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1);
      const request = (submitted.approval as PurchasingRecord).id as string,
        key = randomUUID();
      const results = await Promise.all([
        f.actions.record(f.checker, request, key, { action: 'APPROVE', expectedVersion: 1 }),
        f.actions.record(f.checker, request, key, { action: 'APPROVE', expectedVersion: 1 }),
      ]);
      expect(results[1]).toEqual(results[0]);
      expect(
        (
          await f.q(
            'SELECT count(*)::int AS n FROM approval_actions WHERE approval_request_id=$1',
            [request],
          )
        ).rows[0]!.n,
      ).toBe(1);
      expect((await f.orders.detail(f.maker, draft.id as string)).status).toBe('APPROVED');
      expect(
        (
          await f.q(
            "SELECT count(*)::int AS n FROM outbox_events WHERE company_id=$1 AND event_type='purchase.order.approved'",
            [f.company],
          )
        ).rows[0]!.n,
      ).toBe(1);
    });
    it('cancellation racing approval commits one compatible terminal transition', async () => {
      const draft = await f.draftOrder();
      const submitted = await f.orders.submit(f.maker, draft.id as string, randomUUID(), 1);
      const request = (submitted.approval as PurchasingRecord).id as string;
      const results = await Promise.allSettled([
        f.actions.record(f.checker, request, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        }),
        f.orders.cancel(
          f.maker,
          draft.id as string,
          randomUUID(),
          submitted.version_no as number,
          'Concurrent withdrawal',
        ),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected');
      expect(
        rejected?.status === 'rejected' &&
          ['VERSION_CONFLICT', 'STATE_CONFLICT'].includes(
            (rejected.reason as { code: string }).code,
          ),
      ).toBe(true);
      const approval = (await f.q('SELECT status FROM approval_requests WHERE id=$1', [request]))
        .rows[0]!;
      expect((await f.orders.detail(f.maker, draft.id as string)).status).toBe(approval.status);
      expect(
        (
          await f.q(
            'SELECT count(*)::int AS n FROM approval_actions WHERE approval_request_id=$1',
            [request],
          )
        ).rows[0]!.n,
      ).toBe(1);
      expect(
        (
          await f.q('SELECT count(*)::int AS n FROM inventory_postings WHERE company_id=$1', [
            f.company,
          ])
        ).rows[0]!.n,
      ).toBe(0);
    });
    it('posting waits for canonical policy update and validates committed flags', async () => {
      const { draft, sku } = await draftReceipt();
      const service = new SkuReceiptPolicyService(f.kernel);
      const policy = ((await service.list(f.maker, sku as string)).items as PurchasingRecord[])[0]!;
      let entered!: () => void, release!: () => void;
      const locked = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = f.kernel.evidence.bind(f.kernel);
      const spy = vi.spyOn(f.kernel, 'evidence').mockImplementation(async (...args) => {
        if (args[2] === 'master.sku_receipt_policy') {
          entered();
          await gate;
        }
        return original(...args);
      });
      const saving = service.save(
        f.maker,
        sku as string,
        randomUUID(),
        {
          batch_required: true,
          expiry_required: false,
          effective_from: policy.effective_from as string,
          effective_to: null,
        },
        policy.id as string,
        policy.version_no as number,
      );
      await locked;
      const posting = Promise.allSettled([
        f.receipts.post(f.maker, draft.id as string, randomUUID(), 1),
      ]);
      try {
        await vi.waitFor(async () => {
          expect(
            (
              await f.q(
                "SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted",
              )
            ).rows[0]!.n,
          ).toBeGreaterThan(0);
        });
      } finally {
        release();
        spy.mockRestore();
      }
      await saving;
      expect((await posting)[0]).toMatchObject({
        status: 'rejected',
        reason: { code: 'VALIDATION_FAILED' },
      });
      expect(await counts(draft.id as string)).toEqual({
        postings: 0,
        policies: 0,
        status: 'DRAFT',
      });
    });
    it('quarantine branch ownership changed after draft blocks posting atomically', async () => {
      const po = await f.order(),
        quarantine = randomUUID(),
        otherBranch = randomUUID();
      await f.q(
        "INSERT INTO stock_locations(id,company_id,branch_id,location_type,code,name,sellable,created_by) VALUES($1,$2,$3,'QUARANTINE','F4-Q','F4 Q',false,$4)",
        [quarantine, f.company, f.branch, f.maker.userId],
      );
      const input = f.receiptInput(po, ['1']);
      input.lines[0]!.condition = 'DAMAGED';
      input.lines[0]!.reason_code_id = f.reason;
      input.lines[0]!.stock_location_id = quarantine;
      const draft = await f.receipts.create(f.maker, randomUUID(), input);
      await f.q(
        "INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES($1,$2,'OTHER','Other','{}',$3)",
        [otherBranch, f.company, f.maker.userId],
      );
      await f.q('UPDATE stock_locations SET branch_id=$1 WHERE id=$2', [otherBranch, quarantine]);
      await expect(
        f.receipts.post(f.maker, draft.id as string, randomUUID(), 1),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      expect(await counts(draft.id as string)).toEqual({
        postings: 0,
        policies: 0,
        status: 'DRAFT',
      });
    });
  },
);
