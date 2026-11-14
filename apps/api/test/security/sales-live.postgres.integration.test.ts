import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { SalesPostService } from '../../src/modules/sales/sales-post.service.js';

// SIP-05 stage 2: the business sales runtime on a plain (non-LOCAL024) database, opened only by
// an approved activation. No tax, total rounded to Rp100, numbers {PREFIX}/{BR}/{YYYYMM}/{0001}.
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'SIP-05 penjualan usaha (LIVE) setelah aktivasi',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      post: SalesPostService,
      customer: { id: string },
      period: string;
    const draft = (qty: string) =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty }],
        }),
        f.context,
      );
    const confirm = (id: string, version = 1) =>
      f.confirm.confirm(
        f.cashier,
        randomUUID(),
        id,
        { expected_version: version },
        f.context,
      ) as Promise<{
        status: string;
        version_no: number;
        synthetic_demo_only: boolean;
      }>;
    const postOrder = (id: string, version: number) =>
      post.post(f.cashier, randomUUID(), id, { expected_version: version }, f.context) as Promise<{
        status: string;
        invoice: { document_no: string; original_amount: string };
      }>;

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await salesConfirmFixture(pg.database, { live: true });
      const inventory = new InventoryPostingService(f.db, f.audit, f.idempotency, f.outbox);
      post = new SalesPostService(
        f.db,
        f.writer.access,
        f.runtime,
        f.audit,
        f.outbox,
        f.idempotency,
        inventory,
        new DocumentNumberService(f.audit),
      );
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code='sales.order.post' ON CONFLICT DO NOTHING`.execute(f.db);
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
      customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Umum' }),
      );
      period = (
        await sql<{
          p: string;
        }>`SELECT to_char(now() AT TIME ZONE 'Asia/Jakarta','YYYYMM') p`.execute(f.db)
      ).rows[0]!.p;
    }, 90000);
    afterAll(async () => {
      await pg?.close();
    });

    it('01 draf usaha: tanpa pajak, total dibulatkan ke Rp100, nomor SO per cabang', async () => {
      const o = await draft('7.0000');
      expect(o).toMatchObject({
        document_no: `SO/SALE_DEMO/${period}/0001`,
        subtotal: '70.07',
        tax_total: '0.00',
        rounding_adjustment: '29.93',
        grand_total: '100.00',
      });
      const audit = (
        await sql<{
          profile: string;
          calc: string;
        }>`SELECT after_json->>'draft_profile' profile,after_json->'profile'->>'calculation_profile' calc FROM audit_logs
          WHERE entity_id=${o.id}::uuid AND action='sales.order.created'`.execute(f.db)
      ).rows[0];
      expect(audit).toEqual({ profile: 'LIVE', calc: 'NO_TAX_ROUND_100' });
    }, 30000);

    it('02 konfirmasi lalu posting menerbitkan faktur INV per cabang dan piutang Rp100', async () => {
      const o = await draft('7.0000');
      expect(o.document_no).toBe(`SO/SALE_DEMO/${period}/0002`);
      const c = await confirm(o.id);
      expect(c).toMatchObject({ status: 'CONFIRMED', synthetic_demo_only: false });
      const r = await postOrder(o.id, c.version_no);
      expect(r).toMatchObject({
        status: 'POSTED',
        invoice: { document_no: `INV/SALE_DEMO/${period}/0001`, original_amount: '100.00' },
      });
      const ar = (
        await sql<{
          amount: string;
        }>`SELECT amount_delta::text amount FROM receivable_ledger l JOIN sales_invoices i ON i.id=l.sales_invoice_id
          WHERE i.sales_order_id=${o.id}::uuid`.execute(f.db)
      ).rows;
      expect(ar).toEqual([{ amount: '100.00' }]);
    }, 30000);

    it('03 total yang dibulatkan menjadi nol tidak dapat diposting', async () => {
      const o = await draft('4.0000');
      expect(o).toMatchObject({ subtotal: '40.04', grand_total: '0.00' });
      const c = await confirm(o.id);
      await expect(postOrder(o.id, c.version_no)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    }, 30000);

    it('04 database menolak penomoran cabang di luar aktivasi', async () => {
      await expect(
        sql`INSERT INTO document_sequences(id,company_id,branch_id,document_type,prefix_template,period_pattern,last_value,reset_policy,effective_from,created_by)
          VALUES(${randomUUID()},${f.company},${f.branch},'SALES_INVOICE','FAKE/{BR}/{PERIOD}/{SEQ:4}','YYYYMM',0,'MONTHLY',now(),${f.actor.userId})`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('05 setelah dinonaktifkan pemeriksa, kasir tidak dapat membuat atau mengonfirmasi', async () => {
      const o = await draft('7.0000');
      await f.activation!.deactivate();
      await expect(draft('7.0000')).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      await expect(confirm(o.id)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
      // The database guard holds the same line even when service checks are bypassed.
      await expect(
        sql`UPDATE sales_orders SET status='CONFIRMED',version_no=version_no+1 WHERE id=${o.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      const list = (await f.reader.list(f.cashier, {})) as {
        items: { creation_available: boolean }[];
      };
      expect(list.items.every((i) => !i.creation_available)).toBe(true);
    }, 30000);
  },
);
