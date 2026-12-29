import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { asOwner } from '../helpers/owner-direct.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';
import { SalesReturnAdapter } from '../../src/modules/returns/sales-return.adapter.js';
import {
  SalesReturnService,
  returnWindow,
} from '../../src/modules/returns/sales-return.service.js';
import {
  SalesReturnReceiveService,
  issueUnitCost,
} from '../../src/modules/returns/sales-return-receive.service.js';
import {
  SalesReturnSettleService,
  splitSettlement,
} from '../../src/modules/returns/sales-return-settle.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { CashSessionOpenService } from '../../src/modules/cash-sessions/cash-session-open.service.js';
import { CashSessionCloseService } from '../../src/modules/cash-sessions/cash-session-close.service.js';
import { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { CashPaymentDraftService } from '../../src/modules/payments/cash-payment-draft.service.js';
import {
  CashContextConfigurationAdapter,
  ReceiptSequenceConfigurationAdapter,
} from '../../src/modules/payments/payment-configuration.adapter.js';
import { PaymentConfigurationProposalService } from '../../src/modules/payments/payment-configuration-proposal.service.js';
import { SalesVoidService } from '../../src/modules/sales/sales-void.service.js';
import { SalesSummaryService } from '../../src/modules/sales-report/sales-summary.service.js';
import { NonCashPaymentService } from '../../src/modules/payments/noncash-payment.service.js';
import { InventoryReadService } from '../../src/modules/inventory/inventory-read.service.js';
import { ProductSkuService } from '../../src/modules/reference-master/product-sku.service.js';
import { ReturnFeeService } from '../../src/modules/returns/return-fee.service.js';
import { DeliveryZoneService } from '../../src/modules/delivery/delivery-zone.service.js';
import { SalesReturnRefundService } from '../../src/modules/returns/sales-return-refund.service.js';
import { SalesReturnRefundAdapter } from '../../src/modules/returns/sales-return-refund.adapter.js';
import { CustomerDepositService } from '../../src/modules/payments/customer-deposit.service.js';
import { CustomerDepositWithdrawalService } from '../../src/modules/payments/customer-deposit-withdrawal.service.js';
import { CustomerDepositWithdrawalAdapter } from '../../src/modules/payments/customer-deposit-withdrawal.adapter.js';

// RET-01/02/03 (Owner decisions 2026-11-26): a return is requested from a posted invoice line,
// within 7 days, for returnable products only, at most what the customer received minus earlier
// live returns, valued from the invoice line; every return waits for the Pemeriksa and moves no
// stock or money (BR-10.01). Business (LIVE) runtime on a disposable database.
type Eligibility = {
  invoice: { id: string; document_no: string };
  problem: string | null;
  lines: {
    sales_invoice_item_id: string;
    returnable_qty: string;
    returned_qty: string;
    line_total: string;
    blocked_reason: string | null;
  }[];
  reasons: { id: string; name: string }[];
};
type Created = {
  id: string;
  document_no: string;
  status: string;
  return_value: string;
  approval: { id: string; status: string };
};

describe('RET-03 jendela retur 7 hari (tanpa database)', () => {
  it('hari ke-7 masih boleh, hari ke-8 tidak; tanggal terima kosong berarti belum sampai', () => {
    expect(returnWindow('2026-12-08', '2026-12-01')).toEqual({ lastDay: '2026-12-08', open: true });
    expect(returnWindow('2026-12-09', '2026-12-01')).toEqual({
      lastDay: '2026-12-08',
      open: false,
    });
    expect(returnWindow('2026-12-31', '2026-12-28')).toEqual({ lastDay: '2027-01-04', open: true });
    expect(returnWindow('2026-12-01', null)).toEqual({ lastDay: null, open: false });
  });
});

describe('RET-04 modal barang retur (tanpa database)', () => {
  it('modal = nilai keluar / jumlah keluar, dibulatkan; tidak diketahui tetap kosong', () => {
    expect(issueUnitCost('-7.0000', '-49.00')).toBe('7.000000');
    expect(issueUnitCost('-3.0000', '-10.00')).toBe('3.333333');
    expect(issueUnitCost('-3.0000', '-20.00')).toBe('6.666667');
    expect(issueUnitCost(null, null)).toBeNull();
    expect(issueUnitCost('0', '0')).toBeNull();
  });
});

describe('RET-06 potong piutang dulu, sisanya uang tunai (tanpa database)', () => {
  it('lunas: semua jadi uang; utang lebih besar: semua memotong utang; sebagian: dibagi', () => {
    expect(splitSettlement('30.03', '0.00')).toEqual({ offset: '0.00', refund: '30.03' });
    expect(splitSettlement('30.03', '70.07')).toEqual({ offset: '30.03', refund: '0.00' });
    expect(splitSettlement('30.03', '10.00')).toEqual({ offset: '10.00', refund: '20.03' });
    expect(splitSettlement('30.03', '30.03')).toEqual({ offset: '30.03', refund: '0.00' });
  });
});

describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'RET-01/02/03 permintaan retur penjualan usaha',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      returns: SalesReturnService,
      receiver: SalesReturnReceiveService,
      settler: SalesReturnSettleService,
      inventory: InventoryPostingService,
      poster: SalesPostService,
      thirdId: string,
      invoiceNo: string,
      invoiceId: string,
      lineId: string,
      reason: string,
      noteReason: string,
      firstId: string;

    const eligibility = (actor = f.cashier) =>
      returns.eligibility(actor, { invoice_no: invoiceNo }) as Promise<Eligibility>;
    const request = (
      items: { qty: string; reason?: string; line?: string }[],
      key = randomUUID(),
      notes?: string,
    ) =>
      returns.create(f.cashier, key, {
        sales_invoice_id: invoiceId,
        ...(notes ? { notes } : {}),
        items: items.map((i) => ({
          sales_invoice_item_id: i.line ?? lineId,
          qty: i.qty,
          reason_code_id: i.reason ?? reason,
        })),
      }) as Promise<Created>;
    const decide = (approvalId: string, action: 'APPROVE' | 'REJECT', actor = f.checker) =>
      f.actions.record(actor, approvalId, randomUUID(), {
        action,
        expectedVersion: 1,
        ...(action === 'REJECT' ? { comment: 'Barang sudah dipakai' } : {}),
      });
    const stock = async () =>
      (
        await sql<{ q: string }>`SELECT coalesce(sum(qty_balance),0)::text q FROM stock_balances
          WHERE company_id=${f.company} AND sku_id=${f.draftSku.id}::uuid`.execute(f.db)
      ).rows[0]!.q;

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await salesConfirmFixture(pg.database, { live: true });
      inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
      poster = new SalesPostService(
        f.db,
        f.writer.access,
        f.runtime,
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
        new DocumentNumberService(f.audit),
      );
      returns = new SalesReturnService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        f.requests,
        new DocumentNumberService(f.audit),
      );
      new SalesReturnAdapter(f.registry, returns).onModuleInit();
      receiver = new SalesReturnReceiveService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
        returns,
      );
      settler = new SalesReturnSettleService(
        f.db,
        new AccessPolicyService(f.db),
        f.audit,
        f.outbox,
        f.idempotency,
        returns,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('sales.order.post','return.sales.create','return.sales.read','return.sales.receive',
          'return.sales.settle','cash.session.open','cash.session.close','payment.receipt.create',
          'payment.receipt.post','sales.order.void')
        ON CONFLICT DO NOTHING`.execute(f.db);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('return.sales.read') ON CONFLICT DO NOTHING`.execute(f.db);
      const policy = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
        VALUES(${policy},${f.company},'sales','return.sales.create','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
        VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        f.db,
      );
      reason = randomUUID();
      noteReason = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by)
        VALUES(${reason},${f.company},'return.sales','SALAH_BELI','Salah beli',false,${f.actor.userId}),
          (${noteReason},${f.company},'return.sales','CACAT','Barang cacat',true,${f.actor.userId})`.execute(
        f.db,
      );
      // The fixture's opening stock has no cost; clear it so the average cost is known (7).
      const opening = (
        await sql<{
          q: string;
        }>`SELECT qty_balance::text q FROM stock_balances WHERE company_id=${f.company}
          AND sku_id=${f.draftSku.id}::uuid AND stock_location_id=${f.location}::uuid`.execute(f.db)
      ).rows[0];
      if (opening && Number(opening.q) > 0) {
        const clear = randomUUID();
        await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by)
          VALUES(${clear},${f.company},'inventory.adjustment','UJI_KOSONG','Uji kosongkan',false,${f.actor.userId})`.execute(
          f.db,
        );
        await inventory.post(f.actor, randomUUID(), {
          posting_type: 'STOCK_ADJUSTMENT',
          movement_type: 'ADJUSTMENT_OUT',
          stock_location_id: f.location,
          sku_id: f.draftSku.id,
          quantity: opening.q,
          reason_code_id: clear,
          occurred_at: new Date().toISOString(),
          reference_type: 'STOCK_ADJUSTMENT',
          reference_id: randomUUID(),
          reference_line_id: randomUUID(),
        });
      }
      await inventory.post(f.actor, randomUUID(), {
        posting_type: 'PURCHASE_RECEIPT',
        movement_type: 'PURCHASE_RECEIPT',
        stock_location_id: f.location,
        sku_id: f.draftSku.id,
        quantity: '50.0000',
        unit_cost: '7.000000',
        occurred_at: new Date().toISOString(),
        reference_type: 'PURCHASE_RECEIPT',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
      });
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Pak Retur' }),
      );
      const o = (await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
        }),
        f.context,
      )) as { id: string };
      const c = (await f.confirm.confirm(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: 1 },
        f.context,
      )) as { version_no: number };
      const posted = (await poster.post(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: c.version_no },
        f.context,
      )) as { invoice: { id: string; document_no: string } };
      invoiceId = posted.invoice.id;
      invoiceNo = posted.invoice.document_no;
    }, 90000);
    afterAll(async () => {
      await pg?.close();
    });

    it('01 cari faktur: baris boleh diretur 7, alasan tersedia; tanpa izin dan faktur asing ditolak', async () => {
      const e = await eligibility();
      expect(e.invoice.document_no).toBe(invoiceNo);
      expect(e.problem).toBeNull();
      expect(e.lines).toHaveLength(1);
      expect(e.lines[0]).toMatchObject({
        returnable_qty: '7.0000',
        returned_qty: '0',
        line_total: '70.07',
        blocked_reason: null,
      });
      lineId = e.lines[0]!.sales_invoice_item_id;
      expect(e.reasons.map((r) => r.name)).toEqual(['Barang cacat', 'Salah beli']);
      await expect(eligibility(f.noPermission)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        returns.eligibility(f.cashier, { invoice_no: 'TIDAK-ADA' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }, 30000);

    it('02 jumlah lebih, alasan salah, alasan wajib catatan, dan produk tidak boleh diretur ditolak', async () => {
      await expect(request([{ qty: '8' }])).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(request([{ qty: '1', reason: randomUUID() }])).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(request([{ qty: '1', reason: noteReason }])).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      await expect(request([{ qty: '0' }])).rejects.toBeTruthy();
      await sql`UPDATE products SET returnable=false,version_no=version_no+1 WHERE company_id=${f.company}
        AND id=(SELECT product_id FROM product_skus WHERE id=${f.draftSku.id}::uuid)`.execute(f.db);
      expect((await eligibility()).lines[0]!.blocked_reason).toBe('Produk ini tidak bisa diretur.');
      await expect(request([{ qty: '1' }])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await sql`UPDATE products SET returnable=true,version_no=version_no+1 WHERE company_id=${f.company}
        AND id=(SELECT product_id FROM product_skus WHERE id=${f.draftSku.id}::uuid)`.execute(f.db);
      expect(
        await sql`SELECT 1 FROM sales_returns WHERE company_id=${f.company}`.execute(f.db),
      ).toMatchObject({ rows: [] });
    }, 30000);

    it('03 ajukan 3 dari 7: nilai dari faktur, menunggu Pemeriksa, stok tidak berubah, ulang aman', async () => {
      const before = await stock();
      const key = randomUUID();
      const r = await request([{ qty: '3' }], key);
      expect(r).toMatchObject({
        status: 'REQUESTED',
        return_value: '30.03',
        approval: { status: 'PENDING' },
      });
      expect(r.document_no).toMatch(/^RTJ\/SALE_DEMO\/\d{6}\/0001$/u);
      firstId = r.id;
      expect(await request([{ qty: '3' }], key)).toEqual(r);
      expect(await stock()).toBe(before);
      const e = await eligibility();
      expect(e.lines[0]).toMatchObject({ returnable_qty: '4.0000', returned_qty: '3.0000' });
      const detail = (await returns.get(f.cashier, r.id)) as {
        status: string;
        items: { qty: string; return_value: string; reason: string }[];
      };
      expect(detail).toMatchObject({
        status: 'REQUESTED',
        items: [{ qty: '3.0000', return_value: '30.03', reason: 'Salah beli' }],
      });
      // The requester cannot approve their own return; the database refuses shortcuts.
      await expect(decide(r.approval.id, 'APPROVE', f.cashier)).rejects.toBeTruthy();
      await expect(
        sql`UPDATE sales_returns SET status='APPROVED',version_no=version_no+1 WHERE id=${r.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE sales_return_items SET requested_qty_base=1 WHERE sales_return_id=${r.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`DELETE FROM sales_returns WHERE id=${r.id}::uuid`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);

    it('04 Pemeriksa menyetujui: status disetujui, ringkasan mudah dibaca, event tercatat', async () => {
      const r = (await returns.get(f.cashier, firstId)) as { approval: { id: string } };
      await decide(r.approval.id, 'APPROVE');
      const after = (await returns.get(f.checker, firstId)) as {
        status: string;
        approved_at: string | null;
      };
      expect(after.status).toBe('APPROVED');
      expect(after.approved_at).not.toBeNull();
      const row = (
        await sql<{ approved_by: string; version_no: number }>`SELECT approved_by,version_no
          FROM sales_returns WHERE id=${firstId}::uuid`.execute(f.db)
      ).rows[0]!;
      expect(row).toEqual({ approved_by: f.checker.userId, version_no: 2 });
      const summary = (await returns.describe(
        f.db as never,
        await returns.row(f.db as never, f.company, firstId),
      )) as { nilai_retur: string; barang: string[] };
      expect(summary.nilai_retur).toBe('Rp 30,03');
      expect(summary.barang[0]).toContain('3');
      const events = (
        await sql<{ event_type: string }>`SELECT event_type FROM outbox_events
          WHERE aggregate_id=${firstId}::uuid ORDER BY created_at`.execute(f.db)
      ).rows.map((e) => e.event_type);
      expect(events).toEqual(['sales.return.requested', 'sales.return.approved']);
    }, 30000);

    it('05 sisa 4 bernilai pas sisa faktur; ditolak Pemeriksa lalu jumlahnya bebas lagi', async () => {
      const second = await request([{ qty: '4', reason: noteReason }], randomUUID(), 'Retak');
      expect(second.return_value).toBe('40.04');
      expect((await eligibility()).lines[0]!.returnable_qty).toBe('0.0000');
      await expect(request([{ qty: '1' }])).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await decide(second.approval.id, 'REJECT');
      expect(((await returns.get(f.cashier, second.id)) as { status: string }).status).toBe(
        'REJECTED',
      );
      expect((await eligibility()).lines[0]!.returnable_qty).toBe('4.0000');
      const third = await request([{ qty: '4' }]);
      expect(third.return_value).toBe('40.04');
      thirdId = third.id;
      const closed = (
        await sql<{ status: string; ended: boolean }>`SELECT status,ended_at IS NOT NULL ended
          FROM sales_returns WHERE id=${second.id}::uuid`.execute(f.db)
      ).rows[0];
      expect(closed).toEqual({ status: 'REJECTED', ended: true });
      const list = (await returns.list(f.cashier)) as {
        items: { document_no: string; status: string }[];
      };
      expect(list.items.map((i) => i.status).sort()).toEqual(['APPROVED', 'REJECTED', 'REQUESTED']);
    }, 30000);

    it('06 database menolak retur yang melebihi barang yang diterima pelanggan', async () => {
      await expect(
        f.db.transaction().execute(async (trx) => {
          const id = randomUUID();
          const head = (
            await sql<{ branch_id: string; sales_order_id: string; customer_id: string }>`SELECT
                branch_id,sales_order_id,customer_id FROM sales_invoices WHERE id=${invoiceId}::uuid`.execute(
              trx,
            )
          ).rows[0]!;
          await sql`INSERT INTO sales_returns(id,company_id,branch_id,document_no,status,created_by,sales_invoice_id,
              sales_order_id,customer_id,requested_at,return_type,return_value,window_start,snapshot_json,snapshot_hash)
            VALUES(${id},${f.company},${head.branch_id}::uuid,${'X-' + id.slice(0, 8)},'REQUESTED',${f.cashier.userId},
              ${invoiceId}::uuid,${head.sales_order_id}::uuid,${head.customer_id}::uuid,now(),'SALES_RETURN',10,
              current_date,'{}',${'0'.repeat(64)})`.execute(trx);
          await sql`INSERT INTO sales_return_items(id,company_id,sales_return_id,line_no,sales_invoice_item_id,
              sales_order_item_id,sku_id,requested_qty_base,return_value,reason_code_id)
            SELECT ${randomUUID()},${f.company},${id}::uuid,1,ii.id,ii.sales_order_item_id,${f.draftSku.id}::uuid,
              1,10,${reason}::uuid FROM sales_invoice_items ii WHERE ii.id=${lineId}::uuid`.execute(
            trx,
          );
        }),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);
    type Detail = {
      status: string;
      version_no: number;
      items: { id: string; qty: string; received_qty: string; condition_code: string }[];
    };
    const detail = async (id = firstId) => (await returns.get(f.cashier, id)) as Detail;
    const receive = async (
      items: { condition: 'SELLABLE' | 'DAMAGED'; qty: string }[],
      opts: { id?: string; key?: string; version?: number; actor?: typeof f.cashier } = {},
    ) => {
      const d = await detail(opts.id ?? firstId);
      return receiver.receive(
        opts.actor ?? f.cashier,
        opts.key ?? randomUUID(),
        opts.id ?? firstId,
        {
          expected_version: opts.version ?? d.version_no,
          items: items.map((i) => ({ sales_return_item_id: d.items[0]!.id, ...i })),
        },
      ) as Promise<{ status: string; version_no: number; receipt_id: string }>;
    };
    const atLocation = async (location: string) =>
      (
        await sql<{ q: string }>`SELECT coalesce(sum(qty_balance),0)::text q FROM stock_balances
          WHERE company_id=${f.company} AND sku_id=${f.draftSku.id}::uuid
            AND stock_location_id=${location}::uuid`.execute(f.db)
      ).rows[0]!.q;

    it('07 terima barang: tanpa izin, belum disetujui, jumlah lebih, dan versi lama ditolak', async () => {
      await expect(
        receive([{ condition: 'SELLABLE', qty: '1' }], { actor: f.noPermission }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        receive([{ condition: 'SELLABLE', qty: '1' }], { id: thirdId }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        receive([
          { condition: 'SELLABLE', qty: '2' },
          { condition: 'DAMAGED', qty: '2' },
        ]),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        receive([{ condition: 'SELLABLE', qty: '1' }], { version: 1 }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      expect((await detail()).status).toBe('APPROVED');
    }, 30000);

    it('08 RET-07 barang harus lengkap: kurang ditolak; lengkap (2 layak jual + 1 rusak) diterima sekali; ulang aman', async () => {
      await expect(receive([{ condition: 'SELLABLE', qty: '2' }])).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      expect((await detail()).status).toBe('APPROVED');
      const before = await atLocation(f.location);
      const key = randomUUID();
      const items = [
        { condition: 'SELLABLE' as const, qty: '2' },
        { condition: 'DAMAGED' as const, qty: '1' },
      ];
      const r = await receive(items, { key });
      expect(r).toMatchObject({ status: 'RECEIVED', version_no: 3 });
      expect(await receive(items, { key, version: 2 })).toEqual(r);
      expect(Number(await atLocation(f.location)) - Number(before)).toBe(2);
      const ledger = (
        await sql<{ movement_type: string; unit_cost: string; value_delta: string }>`SELECT
            movement_type,unit_cost::text,value_delta::text FROM inventory_ledger
          WHERE reference_type='SALES_RETURN_RECEIPT' AND reference_id=${r.receipt_id}::uuid
          ORDER BY movement_type DESC`.execute(f.db)
      ).rows;
      expect(ledger).toEqual([
        { movement_type: 'SALES_RETURN_SELLABLE', unit_cost: '7.000000', value_delta: '14.00' },
        { movement_type: 'SALES_RETURN_DAMAGED', unit_cost: '7.000000', value_delta: '7.00' },
      ]);
      expect((await detail()).items[0]).toMatchObject({
        received_qty: '3.0000',
        condition_code: 'MIXED',
      });
    }, 30000);

    it('09 rusak masuk lokasi barang rusak cabang (tidak dijual); retur disetujui yang barangnya tidak dibawa dibatalkan', async () => {
      const loc = (
        await sql<{
          id: string;
          sellable: boolean;
          warehouse_id: string | null;
        }>`SELECT l.id,l.sellable,l.warehouse_id FROM stock_locations l
          WHERE l.company_id=${f.company} AND l.location_type='DAMAGED'`.execute(f.db)
      ).rows;
      expect(loc).toHaveLength(1);
      expect(loc[0]).toMatchObject({ sellable: false, warehouse_id: null });
      expect(await atLocation(loc[0]!.id)).toBe('1.0000');
      await expect(receive([{ condition: 'SELLABLE', qty: '1' }])).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      const events = (
        await sql<{ event_type: string }>`SELECT event_type FROM outbox_events
          WHERE aggregate_id=${firstId}::uuid ORDER BY created_at`.execute(f.db)
      ).rows.map((e) => e.event_type);
      expect(events.filter((e) => e === 'sales.return.received')).toHaveLength(1);
      // RET-07: the third return is approved, but the customer never brings the goods.
      const third = (await returns.get(f.cashier, thirdId)) as { version_no: number };
      await expect(
        returns.cancel(f.cashier, randomUUID(), thirdId, {
          expected_version: third.version_no,
          note: 'Tidak datang',
        }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const approvalId = (
        await sql<{ id: string }>`SELECT approval_request_id::text id FROM sales_returns
          WHERE id=${thirdId}::uuid`.execute(f.db)
      ).rows[0]!.id;
      await decide(approvalId, 'APPROVE');
      const approved = (await returns.get(f.cashier, thirdId)) as { version_no: number };
      await expect(
        returns.cancel(f.noPermission, randomUUID(), thirdId, {
          expected_version: approved.version_no,
          note: 'x',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        returns.cancel(f.cashier, randomUUID(), thirdId, {
          expected_version: approved.version_no - 1,
          note: 'Tidak datang',
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const stockBefore = await stock();
      const key = randomUUID();
      const cancelled = await returns.cancel(f.cashier, key, thirdId, {
        expected_version: approved.version_no,
        note: 'Pelanggan tidak membawa semua barang',
      });
      expect(cancelled).toMatchObject({ status: 'CANCELLED' });
      expect(
        await returns.cancel(f.cashier, key, thirdId, {
          expected_version: approved.version_no,
          note: 'Pelanggan tidak membawa semua barang',
        }),
      ).toEqual(cancelled);
      expect(await stock()).toBe(stockBefore);
      await expect(
        receive([{ condition: 'SELLABLE', qty: '4' }], { id: thirdId }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      // The database refuses a receipt left partly received, and cancelling a received return.
      await expect(
        sql`UPDATE sales_returns SET status='CANCELLED',version_no=version_no+1,ended_at=now(),
          updated_by=${f.actor.userId} WHERE id=${firstId}::uuid`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);

    it('10 database menolak jalan pintas: ubah/hapus penerimaan, status diterima tanpa penerimaan', async () => {
      await expect(
        sql`UPDATE sales_return_receipts SET note='x' WHERE sales_return_id=${firstId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`DELETE FROM sales_return_receipt_items WHERE company_id=${f.company}`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE sales_return_items SET received_qty_base=1,condition_code='SELLABLE'
          WHERE sales_return_id=${thirdId}::uuid`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        sql`UPDATE sales_returns SET status='RECEIVED',version_no=version_no+1,updated_by=${f.actor.userId}
          WHERE id=${firstId}::uuid`.execute(f.db),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);
    const invoiceState = async (id = invoiceId) =>
      (
        await sql<{ paid: string; remaining: string; status: string; balance: string }>`SELECT
            paid_amount_cache::text paid,remaining_amount_cache::text remaining,payment_status status,
            (SELECT sum(amount_delta) FROM receivable_ledger r WHERE r.sales_invoice_id=i.id)::text balance
          FROM sales_invoices i WHERE id=${id}::uuid`.execute(f.db)
      ).rows[0]!;
    const settle = async (id: string, key = randomUUID(), actor = f.cashier) => {
      const d = (await returns.get(f.cashier, id)) as { version_no: number };
      return settler.settle(actor, key, id, { expected_version: d.version_no }) as Promise<{
        status: string;
        offset_amount: string;
        refund_amount: string;
      }>;
    };

    it('11 faktur belum lunas: retur memotong piutang dulu, tanpa uang keluar; ulang aman', async () => {
      const preview = (await settler.preview(f.cashier, firstId)) as {
        invoice_owed: string;
        offset_amount: string;
        refund_amount: string;
        problem: string | null;
      };
      expect(preview).toMatchObject({
        // The invoice total is rounded to Rp100 (70.07 -> 100.00).
        invoice_owed: '100.00',
        offset_amount: '30.03',
        refund_amount: '0.00',
        problem: null,
      });
      await expect(settle(firstId, randomUUID(), f.noPermission)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(settle(thirdId)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const key = randomUUID();
      const r = await settle(firstId, key);
      expect(r).toMatchObject({ status: 'SETTLED', offset_amount: '30.03', refund_amount: '0.00' });
      expect(await settler.settle(f.cashier, key, firstId, { expected_version: 3 })).toEqual(r);
      expect(await invoiceState()).toEqual({
        paid: '30.03',
        remaining: '69.97',
        status: 'PARTIAL',
        balance: '69.97',
      });
      await expect(settle(firstId)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        sql`UPDATE sales_return_settlements SET refund_amount=1 WHERE sales_return_id=${firstId}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);

    it('12 penjualan tunai lunas: retur dikembalikan tunai dari laci kasir, laci tetap bisa ditutup', async () => {
      const audit = new AuditService();
      const access = new AccessPolicyService(f.db);
      const numbers = new DocumentNumberService(audit);
      // Store setup through the real maker-checker path: cash session and receipt numbering,
      // the cash method at this counter.
      await sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
        VALUES(${randomUUID()},${f.company},NULL,'CASH_SESSION','KAS-{SEQ}','NONE',0,'NONE',now(),${f.actor.userId})`.execute(
        f.db,
      );
      const makerRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.actor.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${makerRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('master.payment_method.update','admin.document_sequence.create') ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      for (const [module, action] of [
        ['master.payment_method', 'master.payment_method.update'],
        ['admin.document_sequence', 'admin.document_sequence.create'],
      ] as const) {
        const policy = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
          VALUES(${policy},${f.company},${module},${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
          VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
      }
      new CashContextConfigurationAdapter(f.registry, access).onModuleInit();
      new ReceiptSequenceConfigurationAdapter(f.registry, access).onModuleInit();
      const proposals = new PaymentConfigurationProposalService(
        f.db,
        access,
        new IdempotencyService(),
        f.requests,
      );
      const approve = (request: string) =>
        f.actions.record(f.checker, request, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        });
      const soon = () => new Date(Date.now() + 1500).toISOString();
      const sequence = (await proposals.proposeSequence(f.actor, randomUUID(), {
        branch_id: f.branch,
        prefix_template: 'KW/{BR}/{PERIOD}/{SEQ:4}',
        period_pattern: 'YYYYMM',
        effective_from: soon(),
        effective_to: null,
      })) as { approval_request_id: string };
      await approve(sequence.approval_request_id);
      const cash = randomUUID();
      await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,created_by)
        VALUES(${cash},${f.company},'TUNAI','Tunai','CASH',${f.actor.userId})`.execute(f.db);
      const context = (await proposals.proposeContext(f.actor, randomUUID(), cash, {
        counter_id: f.counter,
        expected_method_version: 1,
        effective_from: soon(),
        effective_to: null,
      })) as { approval_request_id: string };
      await approve(context.approval_request_id);
      // The 000069 configuration permissions stay granted to nobody outside this setup.
      await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${makerRole}
        AND permission_id IN (SELECT id FROM permissions
          WHERE code IN ('master.payment_method.update','admin.document_sequence.create'))`.execute(
        f.db,
      );
      await new Promise((done) => setTimeout(done, 1800));
      const drawer = await new CashSessionOpenService(
        f.db,
        access,
        f.idempotency,
        f.audit,
        f.outbox,
        numbers,
      ).open(f.cashier, randomUUID(), { counter_id: f.counter, opening_amount: '100.00' });

      // A pickup sale of 7 (70.07, invoice rounded to 100.00), paid in cash at the counter.
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Pak Tunai' }),
      );
      const o = (await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
        }),
        f.context,
      )) as { id: string };
      const c = (await f.confirm.confirm(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: 1 },
        f.context,
      )) as { version_no: number };
      const sale = (await poster.post(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: c.version_no },
        f.context,
      )) as { invoice: { id: string; document_no: string } };
      const post = new CashPaymentPostService(
        f.db,
        access,
        new IdempotencyService(),
        f.audit,
        f.outbox,
      );
      const draft = await new CashPaymentDraftService(
        f.db,
        post,
        access,
        new IdempotencyService(),
        f.audit,
        f.outbox,
        numbers,
      ).create(f.cashier, randomUUID(), {
        invoice_document_no: sale.invoice.document_no,
        payment_method_code: 'TUNAI',
        amount: '100.00',
        tendered_amount: '100.00',
        change_amount: '0.00',
        reference_no: null,
      });
      await post.post(f.cashier, randomUUID(), draft.id, draft.draft_post_intent);
      expect(await invoiceState(sale.invoice.id)).toMatchObject({
        remaining: '0.00',
        balance: '0.00',
      });

      // Return 1 of 7: request, approve, receive, then settle in cash.
      const lineOf = (
        await sql<{
          id: string;
        }>`SELECT id FROM sales_invoice_items WHERE sales_invoice_id=${sale.invoice.id}::uuid`.execute(
          f.db,
        )
      ).rows[0]!.id;
      const r = (await returns.create(f.cashier, randomUUID(), {
        sales_invoice_id: sale.invoice.id,
        items: [{ sales_invoice_item_id: lineOf, qty: '1', reason_code_id: reason }],
      })) as Created;
      expect(r.return_value).toBe('10.01');
      await decide(r.approval.id, 'APPROVE');
      await receive([{ condition: 'SELLABLE', qty: '1' }], { id: r.id });
      const preview = (await settler.preview(f.cashier, r.id)) as Record<string, unknown>;
      expect(preview).toMatchObject({
        invoice_owed: '0.00',
        offset_amount: '0.00',
        refund_amount: '10.01',
        problem: null,
        drawer: { id: drawer.id },
      });
      // A void is refused once the sale has a return.
      const voidContext = (await new SalesVoidService(
        f.db,
        access,
        f.runtime,
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
        f.requests,
      ).context(f.cashier, o.id, f.context)) as { blockers: string[] };
      expect(voidContext.blockers).toContain('HAS_RETURN');

      const done = await settle(r.id);
      expect(done).toMatchObject({
        status: 'SETTLED',
        offset_amount: '0.00',
        refund_amount: '10.01',
      });
      expect(await invoiceState(sale.invoice.id)).toMatchObject({
        remaining: '0.00',
        balance: '0.00',
      });
      const money = (
        await sql<{
          expected: string;
          refunds: string;
        }>`SELECT expected_amount_cache::text expected,
            (SELECT sum(amount_delta) FROM cash_movements m WHERE m.cash_session_id=s.id
              AND m.movement_type='SALES_RETURN_REFUND')::text refunds
          FROM cash_sessions s WHERE id=${drawer.id}::uuid`.execute(f.db)
      ).rows[0]!;
      expect(money).toEqual({ expected: '189.99', refunds: '-10.01' });
      const session = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM cash_sessions WHERE id=${drawer.id}::uuid`.execute(f.db)
      ).rows[0]!;
      const closed = await new CashSessionCloseService(
        f.db,
        access,
        f.idempotency,
        f.audit,
        f.outbox,
        f.requests,
      ).close(f.cashier, randomUUID(), drawer.id, {
        expected_version: session.version_no,
        counted_amount: '189.99',
      });
      expect(closed).toMatchObject({ status: 'CLOSED' });
    }, 90000);
    it('13 COST-01 laporan: penjualan bersih dikurangi retur; laba kotor hanya dengan izin modal', async () => {
      const grant = async (codes: string[]) =>
        sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(f.db);
      // report.read is catalog-only in shared-database tests (permission-catalog test): revoke after.
      const revoke = () =>
        sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${f.cashierRole}
          AND permission_id IN (SELECT id FROM permissions
            WHERE code IN ('report.read','report.margin.read'))`.execute(f.db);
      await grant(['report.read', 'sales.order.read']);
      try {
        const report = new SalesSummaryService(f.db, new AccessPolicyService(f.db));
        type Summary = {
          metric_version: string;
          totals: {
            booked_sales: string;
            returns_settled: number;
            returns_value: string;
            net_sales: string;
          };
          profit: Record<string, unknown> | null;
        };
        const without = (await report.summary(f.cashier, {})) as Summary;
        expect(without.metric_version).toBe('SALES-SUMMARY-2');
        // Two pickup sales of 7 x 10.01 (each invoice rounded to 100.00); returns of 30.03 and 10.01.
        expect(without.totals).toMatchObject({
          booked_sales: '200.00',
          returns_settled: 2,
          returns_value: '40.04',
          net_sales: '159.96',
        });
        expect(without.profit).toBeNull();
        await grant(['report.margin.read']);
        const withMargin = (await report.summary(f.cashier, {})) as Summary;
        // Goods left at 7.00 each (14 x 7 = 98.00); returned goods came back at 7.00 (4 x 7 = 28.00).
        expect(withMargin.profit).toEqual({
          method: 'WEIGHTED_AVERAGE',
          goods_sales: '140.14',
          cogs: '98.00',
          returns_value: '40.04',
          returns_cost: '28.00',
          net_goods_sales: '100.10',
          net_cogs: '70.00',
          gross_profit: '30.10',
          margin_percent: '30.07',
          not_delivered: { lines: 0, sales: '0.00' },
          unknown_cost: { lines: 0, sales: '0.00' },
          unknown_cost_returns: '0.00',
        });
      } finally {
        await revoke();
      }
    }, 30000);
    it('14 RFD-01 faktur dibayar transfer: uang retur lewat transfer balik yang disetujui Pemeriksa, bukan laci', async () => {
      const audit = new AuditService();
      const access = new AccessPolicyService(f.db);
      const makerRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.actor.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      // Catalog-only permissions are granted to nobody outside this test (permission-catalog test).
      const revoke = () =>
        sql`DELETE FROM role_permissions WHERE company_id=${f.company}
          AND role_id IN (${makerRole}::uuid,${f.checkerRole}::uuid)
          AND permission_id IN (SELECT id FROM permissions
            WHERE code IN ('master.payment_method.update','return.sales.refund_transfer'))`.execute(
          f.db,
        );
      try {
        // Store setup: a bank transfer method enabled at the counter (maker-checker), a bank.
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${makerRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code='master.payment_method.update' ON CONFLICT DO NOTHING`.execute(f.db);
        const transfer = randomUUID(),
          bank = randomUUID(),
          otherBank = randomUUID();
        await sql`INSERT INTO payment_methods(id,company_id,code,name,method_type,requires_reference,created_by)
          VALUES(${transfer},${f.company},'TRANSFER','Transfer bank','BANK_TRANSFER',true,${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO banks(id,company_id,code,name,account_no_masked,account_name,created_by)
          VALUES(${bank},${f.company},'BCA-UJI','BCA','•••• 0000','Toko uji',${f.actor.userId}),
            (${otherBank},${f.company},'MATI','Bank tutup','•••• 1111','Toko uji',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`UPDATE banks SET active=false WHERE id=${otherBank}::uuid`.execute(f.db);
        const proposals = new PaymentConfigurationProposalService(
          f.db,
          access,
          new IdempotencyService(),
          f.requests,
        );
        const queued = (await proposals.proposeContext(f.actor, randomUUID(), transfer, {
          counter_id: f.counter,
          expected_method_version: 1,
          effective_from: new Date(Date.now() + 1500).toISOString(),
          effective_to: null,
        })) as { approval_request_id: string };
        await f.actions.record(f.checker, queued.approval_request_id, randomUUID(), {
          action: 'APPROVE',
          expectedVersion: 1,
        });
        await new Promise((done) => setTimeout(done, 1800));
        // The Pemeriksa approves transfer refunds; the Owner/Finance (here: the checker) records them.
        const policy = randomUUID();
        await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
          VALUES(${policy},${f.company},'sales','return.sales.refund_transfer','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
          f.db,
        );
        await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
          VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
          f.db,
        );
        const refunds = new SalesReturnRefundService(
          f.db,
          access,
          f.audit,
          f.outbox,
          f.idempotency,
          f.requests,
          returns,
          settler,
        );
        new SalesReturnRefundAdapter(f.registry, refunds).onModuleInit();

        // A pickup sale of 7 (invoice 100.00) paid fully by bank transfer.
        const customer = await f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ name: 'Bu Transfer' }),
        );
        const o = (await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({
            customer_id: customer.id,
            items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
          }),
          f.context,
        )) as { id: string };
        const c = (await f.confirm.confirm(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: 1 },
          f.context,
        )) as { version_no: number };
        const sale = (await poster.post(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: c.version_no },
          f.context,
        )) as { invoice: { id: string; document_no: string } };
        const noncash = new NonCashPaymentService(
          f.db,
          access,
          new IdempotencyService(),
          f.audit,
          f.outbox,
          new DocumentNumberService(audit),
          new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
        );
        const draft = await noncash.create(f.cashier, randomUUID(), {
          invoice_document_no: sale.invoice.document_no,
          payment_method_code: 'TRANSFER',
          amount: '100.00',
          reference_no: 'TRX RETUR 01',
          bank_id: bank,
        });
        await noncash.post(f.cashier, randomUUID(), draft.id, {
          expected_version: draft.version_no,
        });

        // Return 1 of 7 (10.01): request, approve, receive.
        const lineOf = (
          await sql<{
            id: string;
          }>`SELECT id FROM sales_invoice_items WHERE sales_invoice_id=${sale.invoice.id}::uuid`.execute(
            f.db,
          )
        ).rows[0]!.id;
        const r = (await returns.create(f.cashier, randomUUID(), {
          sales_invoice_id: sale.invoice.id,
          items: [{ sales_invoice_item_id: lineOf, qty: '1', reason_code_id: reason }],
        })) as Created;
        await decide(r.approval.id, 'APPROVE');
        await receive([{ condition: 'SELLABLE', qty: '1' }], { id: r.id });
        const version = async () =>
          ((await returns.get(f.cashier, r.id)) as { version_no: number }).version_no;

        const preview = (await settler.preview(f.cashier, r.id)) as Record<string, unknown>;
        expect(preview).toMatchObject({
          offset_amount: '0.00',
          refund_amount: '10.01',
          refund_route: 'TRANSFER',
          transfer: null,
          can_pay_transfer: false,
        });
        expect(String(preview.problem)).toMatch(/transfer balik/u);
        // Not from the cash drawer, and not before it is requested and approved.
        await expect(settle(r.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code='return.sales.refund_transfer' ON CONFLICT DO NOTHING`.execute(f.db);
        const payBody = async (extra: Record<string, unknown> = {}) => ({
          expected_version: await version(),
          bank_id: bank,
          reference_no: 'BALIK 0001',
          ...extra,
        });
        await expect(
          refunds.pay(f.checker, randomUUID(), r.id, await payBody()),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

        // 1. The cashier asks; repeat is safe; a second request is refused; no right is refused.
        await expect(
          refunds.request(f.noPermission, randomUUID(), r.id, {
            expected_version: await version(),
          }),
        ).rejects.toMatchObject({ status: expect.any(Number) });
        const key = randomUUID();
        const asked = (await refunds.request(f.cashier, key, r.id, {
          expected_version: await version(),
        })) as { status: string; refund_amount: string; approval: { id: string } };
        expect(asked).toMatchObject({
          status: 'REQUESTED',
          offset_amount: '0.00',
          refund_amount: '10.01',
        });
        expect(
          await refunds.request(f.cashier, key, r.id, { expected_version: await version() }),
        ).toEqual(asked);
        await expect(
          refunds.request(f.cashier, randomUUID(), r.id, { expected_version: await version() }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        await expect(
          refunds.pay(f.checker, randomUUID(), r.id, await payBody()),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });

        // 2. The Pemeriksa approves; nothing moves yet.
        await decide(asked.approval.id, 'APPROVE');
        expect(await invoiceState(sale.invoice.id)).toMatchObject({
          remaining: '0.00',
          balance: '0.00',
        });
        expect(await settler.preview(f.checker, r.id)).toMatchObject({
          transfer: { status: 'APPROVED', approval_status: 'APPROVED' },
          can_pay_transfer: true,
        });

        // 3. The Owner/Finance records the transfer: cashier has no right, inactive bank refused.
        await expect(
          refunds.pay(f.cashier, randomUUID(), r.id, await payBody()),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          refunds.pay(f.checker, randomUUID(), r.id, await payBody({ bank_id: otherBank })),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
        const payKey = randomUUID();
        const body = await payBody();
        const paid = await refunds.pay(f.checker, payKey, r.id, body);
        expect(paid).toMatchObject({
          status: 'SETTLED',
          offset_amount: '0.00',
          refund_amount: '10.01',
          refund_method: 'TRANSFER',
          reference_no: 'BALIK 0001',
        });
        expect(await refunds.pay(f.checker, payKey, r.id, body)).toEqual(paid);
        expect(await invoiceState(sale.invoice.id)).toMatchObject({
          paid: '100.00',
          remaining: '0.00',
          balance: '0.00',
        });
        const effects = (
          await sql<{
            method: string;
            cash: string | null;
            transfer: string;
            moves: string;
          }>`SELECT k.refund_method method,k.cash_session_id cash,t.status transfer,
              (SELECT count(*) FROM cash_movements m WHERE m.reference_id=k.id)::text moves
            FROM sales_return_settlements k
            JOIN sales_return_refund_transfers t ON t.id=k.refund_transfer_id
            WHERE k.sales_return_id=${r.id}::uuid`.execute(f.db)
        ).rows;
        expect(effects).toEqual([{ method: 'TRANSFER', cash: null, transfer: 'PAID', moves: '0' }]);
        // The database refuses shortcuts: a paid transfer cannot change or be deleted.
        await expect(
          sql`UPDATE sales_return_refund_transfers SET reference_no='LAIN' WHERE sales_return_id=${r.id}::uuid`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          sql`DELETE FROM sales_return_refund_transfers WHERE sales_return_id=${r.id}::uuid`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });

        // OWNER-DIRECT-01: the Owner asks, approves and pays a second return alone, with reasons.
        await asOwner(
          f.db,
          {
            company: f.company,
            user: f.cashier.userId,
            approverRole: f.checkerRole,
            permissions: ['return.sales.refund_transfer'],
          },
          async () => {
            const own = (approval: string) =>
              f.actions.record(f.cashier, approval, randomUUID(), {
                action: 'APPROVE',
                comment: 'Saya tangani sendiri',
                expectedVersion: 1,
              });
            const mine = (await returns.create(f.cashier, randomUUID(), {
              sales_invoice_id: sale.invoice.id,
              items: [{ sales_invoice_item_id: lineOf, qty: '1', reason_code_id: reason }],
            })) as Created;
            await own(mine.approval.id);
            await receive([{ condition: 'SELLABLE', qty: '1' }], { id: mine.id });
            const mineVersion = async () =>
              ((await returns.get(f.cashier, mine.id)) as { version_no: number }).version_no;
            const refund = (await refunds.request(f.cashier, randomUUID(), mine.id, {
              expected_version: await mineVersion(),
            })) as { approval: { id: string } };
            await own(refund.approval.id);
            expect(
              await refunds.pay(f.cashier, randomUUID(), mine.id, {
                expected_version: await mineVersion(),
                bank_id: bank,
                reference_no: 'BALIK 0002',
              }),
            ).toMatchObject({ status: 'SETTLED', refund_method: 'TRANSFER' });
          },
        );
      } finally {
        await revoke();
      }
    }, 90000);
    it('15 DEP-01 setor deposit pelanggan: tunai masuk laci, transfer dengan referensi, saldo tidak bisa minus', async () => {
      const access = new AccessPolicyService(f.db);
      const cashierRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.cashier.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      const deposits = new CustomerDepositService(
        f.db,
        access,
        f.audit,
        f.outbox,
        f.idempotency,
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const methods = new Map(
        (
          await sql<{ code: string; id: string }>`SELECT code,id FROM payment_methods
            WHERE company_id=${f.company} AND code IN ('TUNAI','TRANSFER')`.execute(f.db)
        ).rows.map((m) => [m.code, m.id]),
      );
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Bu Deposit' }),
      );
      try {
        await expect(deposits.read(f.cashier, customer.id)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code LIKE 'finance.deposit.%' ON CONFLICT DO NOTHING`.execute(f.db);
        expect(await deposits.read(f.cashier, customer.id)).toMatchObject({
          balance: '0.00',
          entries: [],
        });
        // Cash needs the cashier's own open drawer at the counter.
        const cashBody = { payment_method_id: methods.get('TUNAI')!, amount: '250000' };
        await expect(
          deposits.topup(f.cashier, randomUUID(), customer.id, cashBody),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const drawer = await new CashSessionOpenService(
          f.db,
          access,
          f.idempotency,
          f.audit,
          f.outbox,
          new DocumentNumberService(new AuditService()),
        ).open(f.cashier, randomUUID(), { counter_id: f.counter, opening_amount: '100.00' });
        const key = randomUUID();
        const cashIn = await deposits.topup(f.cashier, key, customer.id, cashBody);
        expect(cashIn).toMatchObject({
          amount: '250000.00',
          method_type: 'CASH',
          balance: '250000.00',
          drawer: { id: drawer.id },
        });
        expect(await deposits.topup(f.cashier, key, customer.id, cashBody)).toEqual(cashIn);
        // Transfer needs its reference, used once.
        const transferBody = { payment_method_id: methods.get('TRANSFER')!, amount: '50000.50' };
        await expect(
          deposits.topup(f.cashier, randomUUID(), customer.id, transferBody),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
        await deposits.topup(f.cashier, randomUUID(), customer.id, {
          ...transferBody,
          reference_no: 'SETOR 01',
        });
        await expect(
          deposits.topup(f.cashier, randomUUID(), customer.id, {
            ...transferBody,
            reference_no: 'SETOR 01',
          }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const read = (await deposits.read(f.cashier, customer.id)) as {
          balance: string;
          entries: { entry_type: string; method_type: string }[];
        };
        expect(read.balance).toBe('300000.50');
        expect(read.entries.map((e) => e.method_type)).toEqual(['BANK_TRANSFER', 'CASH']);
        const money = (
          await sql<{ expected: string }>`SELECT expected_amount_cache::text expected
            FROM cash_sessions WHERE id=${drawer.id}::uuid`.execute(f.db)
        ).rows[0]!;
        expect(money.expected).toBe('250100.00');
        // BR-05.08 and immutability are enforced by the database itself.
        await expect(
          sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
              customer_id,entry_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.actor.userId},${customer.id}::uuid,
              'WITHDRAW',-300000.51,'test',${randomUUID()})`.execute(f.db),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          sql`UPDATE customer_deposit_ledger SET amount_delta=1 WHERE customer_id=${customer.id}::uuid`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });
        // The drawer still closes: cash close recognises the deposit top-up.
        const session = (
          await sql<{
            version_no: number;
          }>`SELECT version_no FROM cash_sessions WHERE id=${drawer.id}::uuid`.execute(f.db)
        ).rows[0]!;
        expect(
          await new CashSessionCloseService(
            f.db,
            access,
            f.idempotency,
            f.audit,
            f.outbox,
            f.requests,
          ).close(f.cashier, randomUUID(), drawer.id, {
            expected_version: session.version_no,
            counted_amount: '250100.00',
          }),
        ).toMatchObject({ status: 'CLOSED' });
      } finally {
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${cashierRole}::uuid
          AND permission_id IN (SELECT id FROM permissions WHERE code LIKE 'finance.deposit.%')`.execute(
          f.db,
        );
      }
    }, 90000);
    it('16 DEP-02 bayar faktur pakai deposit: hutang dan saldo turun bersama, tidak bisa melebihi', async () => {
      const access = new AccessPolicyService(f.db);
      const cashierRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.cashier.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      const deposits = new CustomerDepositService(
        f.db,
        access,
        f.audit,
        f.outbox,
        f.idempotency,
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const transfer = (
        await sql<{ id: string }>`SELECT id FROM payment_methods WHERE company_id=${f.company}
          AND code='TRANSFER'`.execute(f.db)
      ).rows[0]!.id;
      try {
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code IN ('finance.deposit.read','finance.deposit.topup') ON CONFLICT DO NOTHING`.execute(
          f.db,
        );
        // A pickup sale of 7 (invoice 100.00), not paid yet.
        const customer = await f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ name: 'Pak Titip' }),
        );
        const o = (await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({
            customer_id: customer.id,
            items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
          }),
          f.context,
        )) as { id: string };
        const c = (await f.confirm.confirm(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: 1 },
          f.context,
        )) as { version_no: number };
        const sale = (await poster.post(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: c.version_no },
          f.context,
        )) as { invoice: { id: string } };
        await deposits.topup(f.cashier, randomUUID(), customer.id, {
          payment_method_id: transfer,
          amount: '80',
          reference_no: 'TITIP 01',
        });
        const body = { sales_invoice_id: sale.invoice.id, amount: '60' };
        await expect(
          deposits.apply(f.cashier, randomUUID(), customer.id, body),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code='finance.deposit.apply' ON CONFLICT DO NOTHING`.execute(f.db);
        // Another customer's invoice is not found; more than the deposit or the debt is refused.
        const other = await f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ name: 'Orang Lain' }),
        );
        await expect(deposits.apply(f.cashier, randomUUID(), other.id, body)).rejects.toMatchObject(
          { code: 'NOT_FOUND' },
        );
        await expect(
          deposits.apply(f.cashier, randomUUID(), customer.id, { ...body, amount: '80.01' }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const key = randomUUID();
        const paid = await deposits.apply(f.cashier, key, customer.id, body);
        expect(paid).toMatchObject({
          amount: '60.00',
          invoice_remaining: '40.00',
          balance: '20.00',
        });
        expect(await deposits.apply(f.cashier, key, customer.id, body)).toEqual(paid);
        expect(await invoiceState(sale.invoice.id)).toMatchObject({
          paid: '60.00',
          remaining: '40.00',
          balance: '40.00',
        });
        await expect(
          deposits.apply(f.cashier, randomUUID(), customer.id, { ...body, amount: '20.01' }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        expect(
          await deposits.apply(f.cashier, randomUUID(), customer.id, { ...body, amount: '20' }),
        ).toMatchObject({ invoice_remaining: '20.00', balance: '0.00' });
        expect(await deposits.read(f.cashier, customer.id)).toMatchObject({ balance: '0.00' });
        // A deposit entry without its source record (top-up/application) is refused at commit.
        await expect(
          f.db.transaction().execute(async (trx) => {
            await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
                customer_id,entry_type,amount_delta,reference_type,reference_id)
              VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.actor.userId},${other.id}::uuid,
                'TOPUP',5,'x',${randomUUID()})`.execute(trx);
          }),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${cashierRole}::uuid
          AND permission_id IN (SELECT id FROM permissions WHERE code LIKE 'finance.deposit.%')`.execute(
          f.db,
        );
      }
    }, 90000);
    it('17 DEP-03 tarik deposit: harus disetujui Pemeriksa, dibayar sekali dari laci atau transfer', async () => {
      const access = new AccessPolicyService(f.db);
      const cashierRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.cashier.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      const deposits = new CustomerDepositService(
        f.db,
        access,
        f.audit,
        f.outbox,
        f.idempotency,
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const withdrawals = new CustomerDepositWithdrawalService(
        f.db,
        access,
        f.audit,
        f.outbox,
        f.idempotency,
        f.requests,
        deposits,
      );
      new CustomerDepositWithdrawalAdapter(f.registry, withdrawals).onModuleInit();
      const policy = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
        VALUES(${policy},${f.company},'finance','finance.deposit.withdraw','COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
        VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
        f.db,
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code='finance.deposit.read' ON CONFLICT DO NOTHING`.execute(f.db);
      const transfer = (
        await sql<{ id: string }>`SELECT id FROM payment_methods WHERE company_id=${f.company}
          AND code='TRANSFER'`.execute(f.db)
      ).rows[0]!.id;
      const bank = (
        await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${f.company}
          AND code='BCA-UJI'`.execute(f.db)
      ).rows[0]!.id;
      type W = { id: string; status: string; version_no: number; approval_request_id: string };
      const decide = (w: W, action: 'APPROVE' | 'REJECT') =>
        f.actions.record(f.checker, w.approval_request_id, randomUUID(), {
          action,
          expectedVersion: 1,
          ...(action === 'REJECT' ? { comment: 'Belum ada konfirmasi' } : {}),
        });
      const reload = async (id: string) =>
        (
          await sql<{ status: string; version_no: number }>`SELECT status,version_no
            FROM customer_deposit_withdrawals WHERE id=${id}::uuid`.execute(f.db)
        ).rows[0]!;
      try {
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code IN ('finance.deposit.read','finance.deposit.topup') ON CONFLICT DO NOTHING`.execute(
          f.db,
        );
        const customer = await f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ name: 'Bu Tarik' }),
        );
        await deposits.topup(f.cashier, randomUUID(), customer.id, {
          payment_method_id: transfer,
          amount: '100',
          reference_no: 'TARIK 01',
        });
        const cashBody = { method_type: 'CASH', amount: '60', reason: 'Proyek batal' };
        await expect(
          withdrawals.request(f.cashier, randomUUID(), customer.id, cashBody),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code='finance.deposit.withdraw' ON CONFLICT DO NOTHING`.execute(f.db);
        // More than the balance is refused; a request moves nothing and waits for the Pemeriksa.
        await expect(
          withdrawals.request(f.cashier, randomUUID(), customer.id, {
            ...cashBody,
            amount: '100.01',
          }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const key = randomUUID();
        const cash = (await withdrawals.request(f.cashier, key, customer.id, cashBody)) as W & {
          approval_status: string;
        };
        expect(cash).toMatchObject({
          status: 'REQUESTED',
          amount: '60.00',
          approval_status: 'PENDING',
        });
        expect(await withdrawals.request(f.cashier, key, customer.id, cashBody)).toEqual(cash);
        expect(await deposits.read(f.cashier, customer.id)).toMatchObject({ balance: '100.00' });
        // A pending withdrawal holds its amount: only 40 is left to request.
        await expect(
          withdrawals.request(f.cashier, randomUUID(), customer.id, {
            ...cashBody,
            amount: '40.01',
          }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        await expect(
          withdrawals.pay(f.cashier, randomUUID(), cash.id, { expected_version: 1 }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        await decide(cash, 'APPROVE');
        expect(await reload(cash.id)).toMatchObject({ status: 'APPROVED', version_no: 2 });
        // Cash needs the payer's own open drawer with enough money.
        await expect(
          withdrawals.pay(f.cashier, randomUUID(), cash.id, { expected_version: 2 }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const drawer = await new CashSessionOpenService(
          f.db,
          access,
          f.idempotency,
          f.audit,
          f.outbox,
          new DocumentNumberService(new AuditService()),
        ).open(f.cashier, randomUUID(), { counter_id: f.counter, opening_amount: '100.00' });
        await expect(
          withdrawals.pay(f.cashier, randomUUID(), cash.id, { expected_version: 1 }),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        const payKey = randomUUID();
        const paid = await withdrawals.pay(f.cashier, payKey, cash.id, { expected_version: 2 });
        expect(paid).toMatchObject({ status: 'PAID', balance: '40.00', drawer: { id: drawer.id } });
        expect(await withdrawals.pay(f.cashier, payKey, cash.id, { expected_version: 2 })).toEqual(
          paid,
        );
        await expect(
          withdrawals.pay(f.cashier, randomUUID(), cash.id, { expected_version: 3 }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        const session = (
          await sql<{
            expected: string;
            version_no: number;
          }>`SELECT expected_amount_cache::text expected,
            version_no FROM cash_sessions WHERE id=${drawer.id}::uuid`.execute(f.db)
        ).rows[0]!;
        expect(session.expected).toBe('40.00');
        // A rejected transfer request can be cancelled; nothing moved.
        const tBody = { method_type: 'BANK_TRANSFER', amount: '40', reason: 'Kembalikan sisa' };
        const rejected = (await withdrawals.request(
          f.cashier,
          randomUUID(),
          customer.id,
          tBody,
        )) as W;
        await expect(
          withdrawals.cancel(f.cashier, randomUUID(), rejected.id, { expected_version: 1 }),
        ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
        await decide(rejected, 'REJECT');
        expect(
          await withdrawals.cancel(f.cashier, randomUUID(), rejected.id, { expected_version: 1 }),
        ).toMatchObject({ status: 'CANCELLED' });
        // An approved transfer needs the store account and its reference.
        const t = (await withdrawals.request(f.cashier, randomUUID(), customer.id, tBody)) as W;
        await decide(t, 'APPROVE');
        await expect(
          withdrawals.pay(f.cashier, randomUUID(), t.id, { expected_version: 2 }),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
        expect(
          await withdrawals.pay(f.cashier, randomUUID(), t.id, {
            expected_version: 2,
            bank_id: bank,
            reference_no: 'TF KEMBALI 01',
          }),
        ).toMatchObject({ status: 'PAID', balance: '0.00', drawer: null });
        expect(
          (await withdrawals.list(f.cashier, customer.id)) as { items: { status: string }[] },
        ).toMatchObject({
          items: [{ status: 'PAID' }, { status: 'CANCELLED' }, { status: 'PAID' }],
        });
        // A WITHDRAW entry without its paid withdrawal is refused at commit.
        await deposits.topup(f.cashier, randomUUID(), customer.id, {
          payment_method_id: transfer,
          amount: '5',
          reference_no: 'TARIK 02',
        });
        await expect(
          f.db.transaction().execute(async (trx) => {
            await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
                customer_id,entry_type,amount_delta,reference_type,reference_id)
              VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.actor.userId},${customer.id}::uuid,
                'WITHDRAW',-5,'customer_deposit_withdrawal',${randomUUID()})`.execute(trx);
          }),
        ).rejects.toMatchObject({ code: '23514' });
        // The drawer still closes: cash close recognises the withdrawal.
        expect(
          await new CashSessionCloseService(
            f.db,
            access,
            f.idempotency,
            f.audit,
            f.outbox,
            f.requests,
          ).close(f.cashier, randomUUID(), drawer.id, {
            expected_version: session.version_no,
            counted_amount: '40.00',
          }),
        ).toMatchObject({ status: 'CLOSED' });
      } finally {
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${cashierRole}::uuid
          AND permission_id IN (SELECT id FROM permissions WHERE code LIKE 'finance.deposit.%')`.execute(
          f.db,
        );
      }
    }, 90000);
    it('18 DEP-04 uang retur disimpan sebagai deposit: tanpa laci/transfer, sekali, tercatat di deposit', async () => {
      const access = new AccessPolicyService(f.db);
      const bank = (
        await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${f.company}
          AND code='BCA-UJI'`.execute(f.db)
      ).rows[0]!.id;
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Bu Retur Deposit' }),
      );
      const o = (await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
        }),
        f.context,
      )) as { id: string };
      const c = (await f.confirm.confirm(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: 1 },
        f.context,
      )) as { version_no: number };
      const sale = (await poster.post(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: c.version_no },
        f.context,
      )) as { invoice: { id: string; document_no: string } };
      const noncash = new NonCashPaymentService(
        f.db,
        access,
        new IdempotencyService(),
        f.audit,
        f.outbox,
        new DocumentNumberService(new AuditService()),
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const draft = await noncash.create(f.cashier, randomUUID(), {
        invoice_document_no: sale.invoice.document_no,
        payment_method_code: 'TRANSFER',
        amount: '100.00',
        reference_no: 'TRX RETUR DEP 01',
        bank_id: bank,
      });
      await noncash.post(f.cashier, randomUUID(), draft.id, {
        expected_version: draft.version_no,
      });
      const lineOf = (
        await sql<{
          id: string;
        }>`SELECT id FROM sales_invoice_items WHERE sales_invoice_id=${sale.invoice.id}::uuid`.execute(
          f.db,
        )
      ).rows[0]!.id;
      const r = (await returns.create(f.cashier, randomUUID(), {
        sales_invoice_id: sale.invoice.id,
        items: [{ sales_invoice_item_id: lineOf, qty: '1', reason_code_id: reason }],
      })) as Created;
      await decide(r.approval.id, 'APPROVE');
      await receive([{ condition: 'SELLABLE', qty: '1' }], { id: r.id });
      expect(await settler.preview(f.cashier, r.id)).toMatchObject({
        refund_amount: '10.01',
        refund_route: 'TRANSFER',
        deposit_problem: null,
      });
      const version = ((await returns.get(f.cashier, r.id)) as { version_no: number }).version_no;
      // Cash is refused (paid by transfer); the customer chooses deposit instead.
      await expect(
        settler.settle(f.cashier, randomUUID(), r.id, { expected_version: version }),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      await expect(
        settler.settle(f.cashier, randomUUID(), r.id, {
          expected_version: version,
          refund_to: 'BANK',
        }),
      ).rejects.toMatchObject({ name: 'ZodError' });
      const key = randomUUID();
      const done = await settler.settle(f.cashier, key, r.id, {
        expected_version: version,
        refund_to: 'DEPOSIT',
      });
      expect(done).toMatchObject({
        status: 'SETTLED',
        offset_amount: '0.00',
        refund_amount: '10.01',
        refund_to: 'DEPOSIT',
        cash_session_id: null,
      });
      expect(
        await settler.settle(f.cashier, key, r.id, {
          expected_version: version,
          refund_to: 'DEPOSIT',
        }),
      ).toEqual(done);
      const deposit = (
        await sql<{ balance: string; n: number; method: string }>`SELECT
            (SELECT sum(amount_delta) FROM customer_deposit_ledger WHERE customer_id=${customer.id}::uuid)::text balance,
            (SELECT count(*) FROM customer_deposit_ledger WHERE customer_id=${customer.id}::uuid
              AND entry_type='RETURN_REFUND')::int n,
            (SELECT refund_method FROM sales_return_settlements WHERE sales_return_id=${r.id}::uuid) method`.execute(
          f.db,
        )
      ).rows[0]!;
      expect(deposit).toEqual({ balance: '10.01', n: 1, method: 'DEPOSIT' });
      expect(await invoiceState(sale.invoice.id)).toMatchObject({
        remaining: '0.00',
        balance: '0.00',
      });
      // A RETURN_REFUND deposit entry without its settlement is refused at commit.
      await expect(
        f.db.transaction().execute(async (trx) => {
          await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
              customer_id,entry_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${f.company},${randomUUID()},1,now(),${f.actor.userId},${customer.id}::uuid,
              'RETURN_REFUND',5,'sales_return_settlement',${randomUUID()})`.execute(trx);
        }),
      ).rejects.toMatchObject({ code: '23514' });
    }, 90000);
    it('19 DASH-01 stok menipis: barang di bawah stok minimum tampil, tanpa izin ditolak', async () => {
      const reader = new InventoryReadService(f.db, new AccessPolicyService(f.db));
      const cashierRole = (
        await sql<{ role_id: string }>`SELECT role_id FROM user_roles WHERE company_id=${f.company}
          AND user_id=${f.cashier.userId} LIMIT 1`.execute(f.db)
      ).rows[0]!.role_id;
      const before = (
        await sql<{ min: string }>`SELECT min_stock_default::text min FROM product_skus
          WHERE id=${f.draftSku.id}::uuid`.execute(f.db)
      ).rows[0]!.min;
      try {
        await expect(reader.lowStock(f.cashier)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(reader.minimums(f.cashier, { pageSize: 1 })).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
          SELECT ${f.company},${cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
          WHERE code='inventory.balance.read' ON CONFLICT DO NOTHING`.execute(f.db);
        await sql`UPDATE product_skus SET min_stock_default=0,version_no=version_no+1 WHERE company_id=${f.company}`.execute(
          f.db,
        );
        expect(await reader.lowStock(f.cashier)).toMatchObject({ total: 0, items: [] });
        await sql`UPDATE product_skus SET min_stock_default=1000000,version_no=version_no+1 WHERE id=${f.draftSku.id}::uuid`.execute(
          f.db,
        );
        const low = await reader.lowStock(f.cashier);
        expect(low.total).toBe(1);
        expect(low.items[0]).toMatchObject({ sku_id: f.draftSku.id, min_stock: '1000000.0000' });
        expect(Number(low.items[0]!.on_hand)).toBeLessThan(1000000);
        // STOK-MIN-01: the list puts it first, pages without gaps, and the minimum is set through
        // the SKU command (audited, version checked).
        const list = (more: object = {}) => reader.minimums(f.cashier, { pageSize: 100, ...more });
        const all = await list();
        expect(all.items[0]).toMatchObject({
          sku_id: f.draftSku.id,
          min_stock: '1000000.0000',
          on_hand: low.items[0]!.on_hand,
        });
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const step: Awaited<ReturnType<typeof list>> = await list({
            pageSize: 1,
            ...(cursor ? { cursor } : {}),
          });
          seen.push(...step.items.map((row) => row.sku_id));
          cursor = step.next;
        } while (cursor);
        expect(seen).toEqual(all.items.map((row) => row.sku_id));
        expect((await list({ status: 'BELOW' })).items).toHaveLength(1);
        expect((await list({ status: 'SET' })).items).toHaveLength(1);
        expect((await list({ status: 'UNSET' })).items).toHaveLength(all.items.length - 1);
        expect((await list({ q: all.items[0]!.sku })).items[0]!.sku_id).toBe(f.draftSku.id);
        const master = new ProductSkuService(f.db, f.audit, f.idempotency, f.outbox);
        const version = all.items[0]!.sku_version_no;
        const saved = await master.updateSku(f.actor, randomUUID(), f.draftSku.id, version, {
          min_stock_default: '2.5',
        });
        expect(saved).toMatchObject({ min_stock_default: '2.5000', version_no: version + 1 });
        await expect(
          master.updateSku(f.actor, randomUUID(), f.draftSku.id, version, {
            min_stock_default: '3',
          }),
        ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
        const audit = (
          await sql<{ before: string; after: string }>`SELECT
              before_json->>'min_stock_default' before,after_json->>'min_stock_default' after
            FROM audit_logs WHERE company_id=${f.company} AND entity_id=${f.draftSku.id}
              AND action='master.sku.updated' ORDER BY created_at DESC LIMIT 1`.execute(f.db)
        ).rows[0];
        expect(audit).toEqual({ before: '1000000.0000', after: '2.5000' });
        // Another change leaves the minimum alone.
        expect(
          await master.updateSku(f.actor, randomUUID(), f.draftSku.id, version + 1, {
            purchase_enabled: true,
          }),
        ).toMatchObject({ min_stock_default: '2.5000' });
      } finally {
        await sql`UPDATE product_skus SET min_stock_default=${before}::numeric,version_no=version_no+1
          WHERE id=${f.draftSku.id}::uuid`.execute(f.db);
        await sql`DELETE FROM role_permissions WHERE company_id=${f.company} AND role_id=${cashierRole}::uuid
          AND permission_id IN (SELECT id FROM permissions WHERE code='inventory.balance.read')`.execute(
          f.db,
        );
      }
    }, 30000);
    it('20 FEE-01 biaya restocking: 10% barang layak jual, 20% rusak; sisanya dikreditkan dan dikembalikan', async () => {
      const access = new AccessPolicyService(f.db);
      const fees = new ReturnFeeService(f.db, access, f.audit, f.outbox, f.idempotency);
      const bank = (
        await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${f.company}
          AND code='BCA-UJI'`.execute(f.db)
      ).rows[0]!.id;
      expect(await fees.read(f.cashier)).toEqual({
        sellable_pct: '0.00',
        damaged_pct: '0.00',
        version_no: null,
      });
      await expect(
        fees.save(f.cashier, randomUUID(), {
          sellable_pct: '10',
          damaged_pct: '20',
          expected_version: null,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code='master.return_fee.manage' ON CONFLICT DO NOTHING`.execute(f.db);
      await expect(
        fees.save(f.actor, randomUUID(), {
          sellable_pct: '51',
          damaged_pct: '0',
          expected_version: null,
        }),
      ).rejects.toMatchObject({ name: 'ZodError' });
      expect(
        await fees.save(f.actor, randomUUID(), {
          sellable_pct: '10',
          damaged_pct: '20',
          expected_version: null,
        }),
      ).toMatchObject({ sellable_pct: '10.00', damaged_pct: '20.00', version_no: 1 });
      await expect(
        fees.save(f.actor, randomUUID(), {
          sellable_pct: '5',
          damaged_pct: '5',
          expected_version: null,
        }),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      try {
        const customer = await f.customerService.saveCustomer(
          f.actor,
          randomUUID(),
          f.input({ name: 'Bu Retur Biaya' }),
        );
        const o = (await f.writer.create(
          f.cashier,
          randomUUID(),
          f.draftInput({
            customer_id: customer.id,
            items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
          }),
          f.context,
        )) as { id: string };
        const c = (await f.confirm.confirm(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: 1 },
          f.context,
        )) as { version_no: number };
        const sale = (await poster.post(
          f.cashier,
          randomUUID(),
          o.id,
          { expected_version: c.version_no },
          f.context,
        )) as { invoice: { id: string; document_no: string } };
        const noncash = new NonCashPaymentService(
          f.db,
          access,
          new IdempotencyService(),
          f.audit,
          f.outbox,
          new DocumentNumberService(new AuditService()),
          new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
        );
        const draft = await noncash.create(f.cashier, randomUUID(), {
          invoice_document_no: sale.invoice.document_no,
          payment_method_code: 'TRANSFER',
          amount: '100.00',
          reference_no: 'TRX RETUR FEE 01',
          bank_id: bank,
        });
        await noncash.post(f.cashier, randomUUID(), draft.id, {
          expected_version: draft.version_no,
        });
        const line = (
          await sql<{ id: string }>`SELECT id FROM sales_invoice_items
            WHERE sales_invoice_id=${sale.invoice.id}::uuid`.execute(f.db)
        ).rows[0]!.id;
        const r = (await returns.create(f.cashier, randomUUID(), {
          sales_invoice_id: sale.invoice.id,
          items: [{ sales_invoice_item_id: line, qty: '3', reason_code_id: reason }],
        })) as Created;
        await decide(r.approval.id, 'APPROVE');
        await receive(
          [
            { condition: 'SELLABLE', qty: '2' },
            { condition: 'DAMAGED', qty: '1' },
          ],
          { id: r.id },
        );
        // 30.03 returned: 2/3 x 10% + 1/3 x 20% = 4.004 -> fee 4.00; 26.03 goes back.
        expect(await settler.preview(f.cashier, r.id)).toMatchObject({
          return_value: '30.03',
          restocking_fee: '4.00',
          restock_sellable_pct: '10.00',
          restock_damaged_pct: '20.00',
          offset_amount: '0.00',
          refund_amount: '26.03',
        });
        const version = ((await returns.get(f.cashier, r.id)) as { version_no: number }).version_no;
        expect(
          await settler.settle(f.cashier, randomUUID(), r.id, {
            expected_version: version,
            refund_to: 'DEPOSIT',
          }),
        ).toMatchObject({ status: 'SETTLED', refund_amount: '26.03', restocking_fee: '4.00' });
        const stored = (
          await sql<{
            fee: string;
            credit: string;
            deposit: string;
          }>`SELECT k.restocking_fee::text fee,
              (SELECT amount_delta::text FROM receivable_ledger l WHERE l.posting_id=k.receivable_posting_id
                AND l.entry_type='RETURN_CREDIT') credit,
              (SELECT sum(amount_delta)::text FROM customer_deposit_ledger d
                WHERE d.customer_id=${customer.id}::uuid) deposit
            FROM sales_return_settlements k WHERE k.sales_return_id=${r.id}::uuid`.execute(f.db)
        ).rows[0]!;
        expect(stored).toEqual({ fee: '4.00', credit: '-26.03', deposit: '26.03' });
        expect(await invoiceState(sale.invoice.id)).toMatchObject({ balance: '0.00' });
        // A settlement (and its fee) cannot be changed afterwards.
        await expect(
          sql`UPDATE sales_return_settlements SET restocking_fee=0 WHERE sales_return_id=${r.id}::uuid`.execute(
            f.db,
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await sql`UPDATE return_fee_settings SET sellable_pct=0,damaged_pct=0,version_no=version_no+1
          WHERE company_id=${f.company}`.execute(f.db);
      }
    }, 90000);
    it('21 PICKUP-01 retur dijemput: zona dikunci saat pengajuan, ongkir jemput dipotong saat diselesaikan', async () => {
      const access = new AccessPolicyService(f.db);
      const zones = new DeliveryZoneService(f.db, access, f.audit, f.outbox, f.idempotency);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('master.delivery_zone.read','master.delivery_zone.manage') ON CONFLICT DO NOTHING`.execute(
        f.db,
      );
      const zone = (await zones.create(f.actor, randomUUID(), {
        name: 'Zona Jemput',
        fee: '5',
      })) as { id: string };
      const far = (await zones.create(f.actor, randomUUID(), {
        name: 'Zona Jauh',
        fee: '1000',
      })) as { id: string };
      const bank = (
        await sql<{ id: string }>`SELECT id FROM banks WHERE company_id=${f.company}
          AND code='BCA-UJI'`.execute(f.db)
      ).rows[0]!.id;
      const customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Pak Retur Jemput' }),
      );
      const o = (await f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
        }),
        f.context,
      )) as { id: string };
      const c = (await f.confirm.confirm(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: 1 },
        f.context,
      )) as { version_no: number };
      const sale = (await poster.post(
        f.cashier,
        randomUUID(),
        o.id,
        { expected_version: c.version_no },
        f.context,
      )) as { invoice: { id: string; document_no: string } };
      const noncash = new NonCashPaymentService(
        f.db,
        access,
        new IdempotencyService(),
        f.audit,
        f.outbox,
        new DocumentNumberService(new AuditService()),
        new CashPaymentPostService(f.db, access, new IdempotencyService(), f.audit, f.outbox),
      );
      const draft = await noncash.create(f.cashier, randomUUID(), {
        invoice_document_no: sale.invoice.document_no,
        payment_method_code: 'TRANSFER',
        amount: '100.00',
        reference_no: 'TRX RETUR JEMPUT',
        bank_id: bank,
      });
      await noncash.post(f.cashier, randomUUID(), draft.id, {
        expected_version: draft.version_no,
      });
      const line = (
        await sql<{ id: string }>`SELECT id FROM sales_invoice_items
          WHERE sales_invoice_id=${sale.invoice.id}::uuid`.execute(f.db)
      ).rows[0]!.id;
      const body = (pickup: string) => ({
        sales_invoice_id: sale.invoice.id,
        pickup_zone_id: pickup,
        items: [{ sales_invoice_item_id: line, qty: '2', reason_code_id: reason }],
      });
      // A pickup fee that eats the whole return value is refused.
      await expect(returns.create(f.cashier, randomUUID(), body(far.id))).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
      const r = (await returns.create(f.cashier, randomUUID(), body(zone.id))) as Created;
      expect(await returns.get(f.cashier, r.id)).toMatchObject({
        return_value: '20.02',
        pickup: zone.id,
        pickup_fee: '5.00',
      });
      // The fee is fixed: a later zone change does not move it.
      await zones.update(f.actor, randomUUID(), zone.id, {
        name: 'Zona Jemput',
        fee: '9',
        expected_version: 1,
      });
      await decide(r.approval.id, 'APPROVE');
      await receive([{ condition: 'SELLABLE', qty: '2' }], { id: r.id });
      expect(await settler.preview(f.cashier, r.id)).toMatchObject({
        pickup_fee: '5.00',
        restocking_fee: '0.00',
        refund_amount: '15.02',
      });
      const version = ((await returns.get(f.cashier, r.id)) as { version_no: number }).version_no;
      expect(
        await settler.settle(f.cashier, randomUUID(), r.id, {
          expected_version: version,
          refund_to: 'DEPOSIT',
        }),
      ).toMatchObject({ status: 'SETTLED', pickup_fee: '5.00', refund_amount: '15.02' });
      const credit = (
        await sql<{
          credit: string;
        }>`SELECT l.amount_delta::text credit FROM sales_return_settlements k
          JOIN receivable_ledger l ON l.posting_id=k.receivable_posting_id AND l.entry_type='RETURN_CREDIT'
          WHERE k.sales_return_id=${r.id}::uuid`.execute(f.db)
      ).rows[0]!.credit;
      expect(credit).toBe('-15.02');
    }, 90000);
  },
);
