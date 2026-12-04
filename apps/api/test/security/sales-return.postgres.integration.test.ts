import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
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

describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'RET-01/02/03 permintaan retur penjualan usaha',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      returns: SalesReturnService,
      receiver: SalesReturnReceiveService,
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
      const inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
      const poster = new SalesPostService(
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
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('sales.order.post','return.sales.create','return.sales.read','return.sales.receive')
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

    it('08 kasir terima 2 layak jual: kembali ke gudang asal dengan modal saat dijual; ulang aman', async () => {
      const before = await atLocation(f.location);
      const key = randomUUID();
      const r = await receive([{ condition: 'SELLABLE', qty: '2' }], { key });
      expect(r).toMatchObject({ status: 'RECEIVING', version_no: 3 });
      expect(await receive([{ condition: 'SELLABLE', qty: '2' }], { key, version: 2 })).toEqual(r);
      expect(Number(await atLocation(f.location)) - Number(before)).toBe(2);
      const ledger = (
        await sql<{ movement_type: string; unit_cost: string; value_delta: string }>`SELECT
            movement_type,unit_cost::text,value_delta::text FROM inventory_ledger
          WHERE reference_type='SALES_RETURN_RECEIPT' AND reference_id=${r.receipt_id}::uuid`.execute(
          f.db,
        )
      ).rows;
      expect(ledger).toEqual([
        { movement_type: 'SALES_RETURN_SELLABLE', unit_cost: '7.000000', value_delta: '14.00' },
      ]);
      expect((await detail()).items[0]).toMatchObject({
        received_qty: '2.0000',
        condition_code: 'SELLABLE',
      });
    }, 30000);

    it('09 terima 1 rusak: masuk lokasi barang rusak cabang (tidak dijual), retur selesai diterima', async () => {
      const r = await receive([{ condition: 'DAMAGED', qty: '1' }]);
      expect(r).toMatchObject({ status: 'RECEIVED', version_no: 4 });
      const loc = (
        await sql<{
          id: string;
          branch_id: string;
          sellable: boolean;
          warehouse_id: string | null;
        }>`SELECT
            l.id,l.branch_id,l.sellable,l.warehouse_id FROM stock_locations l
          WHERE l.company_id=${f.company} AND l.location_type='DAMAGED'`.execute(f.db)
      ).rows;
      expect(loc).toHaveLength(1);
      expect(loc[0]).toMatchObject({ sellable: false, warehouse_id: null });
      expect(await atLocation(loc[0]!.id)).toBe('1.0000');
      const d = await detail();
      expect(d).toMatchObject({ status: 'RECEIVED' });
      expect(d.items[0]).toMatchObject({ received_qty: '3.0000', condition_code: 'MIXED' });
      await expect(receive([{ condition: 'SELLABLE', qty: '1' }])).rejects.toMatchObject({
        code: 'STATE_CONFLICT',
      });
      const events = (
        await sql<{ event_type: string }>`SELECT event_type FROM outbox_events
          WHERE aggregate_id=${firstId}::uuid ORDER BY created_at`.execute(f.db)
      ).rows.map((e) => e.event_type);
      expect(events.filter((e) => e === 'sales.return.received')).toHaveLength(2);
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
  },
);
