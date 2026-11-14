import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/common/contracts.js';
import {
  parsePosDraftCreateInput,
  salesDraftCreateSyntax,
} from '../../src/modules/sales/sales-draft-input.js';
const id = (value: number) => `73000000-0000-4000-8000-${value.toString().padStart(12, '0')}`;
const context = { branch_id: id(1), counter_id: id(2) };
const body = () => ({
  ...context,
  customer_id: null,
  fulfillment_type: 'PICKUP' as const,
  items: [{ sku_id: id(3), unit_id: id(4), qty: '1' }],
  client_reference: 'Data contoh',
});
describe('AC-CMD-01-02 subset syntax POS; bukan API writer/calculator/otorisasi', () => {
  it('CMD-01 exact quantity dan walk-in tanpa menghasilkan total/nomor/status', () => {
    const parsed = parsePosDraftCreateInput(body(), context);
    expect(parsed.items[0]?.qty).toBe('1.0000');
    expect(parsed.customer_id).toBeNull();
    for (const field of ['grand_total', 'tax_total', 'document_no', 'status', 'usable_for_sale'])
      expect(parsed).not.toHaveProperty(field);
    expect(parsed.client_reference).toBe('Data contoh');
  });
  it('precision numeric(19,4) tetap exact tanpa memilih pembulatan', () => {
    const input = body();
    input.items[0]!.qty = '999999999999999.9999';
    expect(parsePosDraftCreateInput(input, context).items[0]?.qty).toBe(input.items[0]!.qty);
    input.items[0]!.qty = '0.0001';
    expect(parsePosDraftCreateInput(input, context).items[0]?.qty).toBe('0.0001');
  });
  it.each(['0', '-1', '1e3', 'NaN', 'Infinity', '1,25', '01', '1.00001', '1000000000000000', ''])(
    'qty caller %j ditolak; bukan normalisasi input UI',
    (qty) => {
      const input = body();
      input.items[0]!.qty = qty;
      expect(() => parsePosDraftCreateInput(input, context)).toThrow();
    },
  );
  it('jumlah JSON number/array kosong/UUID tidak sah tidak menjadi Sales input', () => {
    expect(() => parsePosDraftCreateInput({ ...body(), items: [] }, context)).toThrow();
    expect(() =>
      parsePosDraftCreateInput({ ...body(), items: [{ ...body().items[0], qty: 1 }] }, context),
    ).toThrow();
    expect(() =>
      parsePosDraftCreateInput(
        { ...body(), items: [{ ...body().items[0], sku_id: 'unknown' }] },
        context,
      ),
    ).toThrow();
    expect(() =>
      parsePosDraftCreateInput(
        { ...body(), items: [{ ...body().items[0], unit_id: 'unknown' }] },
        context,
      ),
    ).toThrow();
  });
  it('counter diperlukan untuk POS dan context mismatch ditolak tanpa lookup/otorisasi palsu', () => {
    const input = body();
    const withoutCounter: Record<string, unknown> = { ...input };
    delete withoutCounter.counter_id;
    expect(() => parsePosDraftCreateInput(withoutCounter, context)).toThrow(AppError);
    expect(() => parsePosDraftCreateInput({ ...input, counter_id: null }, context)).toThrow(
      AppError,
    );
    expect(() => parsePosDraftCreateInput({ ...input, branch_id: id(99) }, context)).toThrow(
      'tidak cocok',
    );
    expect(() => parsePosDraftCreateInput({ ...input, counter_id: id(99) }, context)).toThrow(
      'tidak cocok',
    );
  });
  it.each([
    'company_id',
    'actor_id',
    'grand_total',
    'subtotal',
    'tax_total',
    'status',
    'document_no',
    'tax_rate',
    'rounding_mode',
    'payment',
    'credit',
    'notes',
    'order_at',
  ])('field di luar CMD-01 %s ditolak', (field) => {
    expect(() =>
      parsePosDraftCreateInput({ ...body(), [field]: 'Data contoh' }, context),
    ).toThrow();
  });
  it.each([
    'id',
    'line_no',
    'stock_location_id',
    'conversion_to_base',
    'minimum_price',
    'cost_snapshot',
    'selling_price',
    'line_total',
    'tax_amount',
  ])('nilai baris server-only/tidak tercantum %s ditolak', (field) => {
    expect(() =>
      parsePosDraftCreateInput(
        { ...body(), items: [{ ...body().items[0], [field]: 'Data contoh' }] },
        context,
      ),
    ).toThrow();
  });
  it('K-PRC-02 tidak diubah: override valid syntax tetap bukan harga Sales sah', () => {
    const input = { ...body(), items: [{ ...body().items[0], price_override: '0.00' }] };
    expect(salesDraftCreateSyntax.parse(input).items[0]?.price_override).toBe('0.00');
    expect(() => parsePosDraftCreateInput(input, context)).toThrow('Binding harga manual');
    expect(() =>
      salesDraftCreateSyntax.parse({
        ...body(),
        items: [{ ...body().items[0], price_override: 0 }],
      }),
    ).toThrow();
  });
  it('adjustment entries belum memiliki kontrak input: tidak diasumsikan TAX atau nol', () => {
    expect(parsePosDraftCreateInput({ ...body(), adjustments: [] }, context).adjustments).toEqual(
      [],
    );
    expect(() =>
      parsePosDraftCreateInput({ ...body(), adjustments: [{ adjustment_type: 'TAX' }] }, context),
    ).toThrow('belum tersedia');
    expect(parsePosDraftCreateInput(body(), context)).not.toHaveProperty('adjustments');
  });
  it('DELIVERY hanya intent input, tidak membentuk reservation/delivery/payment', () => {
    const parsed = parsePosDraftCreateInput({ ...body(), fulfillment_type: 'DELIVERY' }, context);
    expect(parsed.fulfillment_type).toBe('DELIVERY');
    for (const field of ['reservation_id', 'delivery_order_id', 'payment_id'])
      expect(parsed).not.toHaveProperty(field);
  });
});
