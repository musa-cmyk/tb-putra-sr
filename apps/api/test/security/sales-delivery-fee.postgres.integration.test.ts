import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingPostgres } from '../helpers/pricing.fixture.js';
import { salesConfirmFixture } from '../helpers/sales-confirm.fixture.js';

// DLV-02 ongkir (Owner decision 2026-11-26): the fee is entered on the sale (DELIVERY only,
// default Rp0) and is part of the payable total, rounded to Rp100 together with the goods (SIP-02).
// Business (LIVE) runtime on a disposable database.
type Draft = {
  id: string;
  version_no: number;
  subtotal: string;
  fee_total: string;
  rounding_adjustment: string;
  grand_total: string;
};
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'DLV-02 ongkir pada draf penjualan usaha',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof salesConfirmFixture>>,
      customer: { id: string };
    const create = (changes: Record<string, unknown>) =>
      f.writer.create(
        f.cashier,
        randomUUID(),
        f.draftInput({
          customer_id: customer.id,
          items: [{ sku_id: f.draftSku.id, unit_id: f.draftUnit.id, qty: '7.0000' }],
          ...changes,
        }),
        f.context,
      ) as Promise<Draft>;
    const patch = (d: Draft, body: Record<string, unknown>) =>
      f.writer.update(
        f.cashier,
        randomUUID(),
        d.id,
        d.version_no,
        body,
        f.context,
      ) as Promise<Draft>;

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await salesConfirmFixture(pg.database, { live: true });
      customer = await f.customerService.saveCustomer(
        f.actor,
        randomUUID(),
        f.input({ name: 'Proyek antar' }),
      );
    }, 90000);
    afterAll(async () => {
      await pg?.close();
    });

    it('01 antar dengan ongkir: total = barang + ongkir, dibulatkan ke Rp100 bersama', async () => {
      // Goods 70.07 (7 x 10.01) + fee 15,000 = 15,070.07 -> 15,100.00 (+29.93).
      const d = await create({ fulfillment_type: 'DELIVERY', delivery_fee: '15000' });
      expect(d).toMatchObject({
        subtotal: '70.07',
        fee_total: '15000.00',
        rounding_adjustment: '29.93',
        grand_total: '15100.00',
      });
      const stored = (
        await sql<{
          fee_total: string;
          grand_total: string;
        }>`SELECT fee_total::text,grand_total::text
          FROM sales_orders WHERE id=${d.id}::uuid`.execute(f.db)
      ).rows[0];
      expect(stored).toEqual({ fee_total: '15000.00', grand_total: '15100.00' });
    }, 30000);

    it('02 ubah draf: ongkir tetap bila tidak diisi, bisa diganti, dan hilang saat jadi ambil sendiri', async () => {
      const d = await create({ fulfillment_type: 'DELIVERY', delivery_fee: '10000' });
      const kept = await patch(d, { settlement_intent: 'CASH' });
      expect(kept.fee_total).toBe('10000.00');
      const changed = await patch(kept, { delivery_fee: '25000' });
      expect(changed).toMatchObject({ fee_total: '25000.00', grand_total: '25100.00' });
      const pickup = await patch(changed, { fulfillment_type: 'PICKUP' });
      expect(pickup).toMatchObject({ fee_total: '0.00', grand_total: '100.00' });
    }, 30000);

    it('03 ambil sendiri dengan ongkir ditolak; ongkir minus/aneh ditolak; database menolak jalan pintas', async () => {
      await expect(
        create({ fulfillment_type: 'PICKUP', delivery_fee: '5000' }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      await expect(
        create({ fulfillment_type: 'DELIVERY', delivery_fee: '-1' }),
      ).rejects.toBeTruthy();
      const p = await create({ fulfillment_type: 'PICKUP' });
      expect(p.fee_total).toBe('0.00');
      await expect(
        sql`UPDATE sales_orders SET fee_total=5000,grand_total=grand_total+5000 WHERE id=${p.id}::uuid`.execute(
          f.db,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    }, 30000);
  },
);
