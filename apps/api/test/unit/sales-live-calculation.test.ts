import { describe, expect, it } from 'vitest';
import {
  calculateSalesDraft,
  calculateSalesLiveDraft,
  deliveryFee,
  resolveDeliveryFee,
} from '../../src/modules/sales/sales-draft-calculation.js';
import { renderDocumentNumber } from '../../src/modules/purchasing/document-number.service.js';
import { salesLiveTemplate } from '../../src/modules/sales/sales-live-numbering.js';

const activation = { id: '00000000-0000-4000-8000-000000000001', version_no: 2 };
const calc = (...lines: [string, string][]) =>
  calculateSalesLiveDraft(
    lines.map(([qty, selling_price]) => ({ qty, selling_price })),
    activation,
  );

describe('SIP-01/02 business calculation: no tax, total HALF_UP to Rp100', () => {
  it('rounds …49 down and …50 up, keeping the signed difference', () => {
    expect(calc(['1.0000', '12349.00'])).toMatchObject({
      subtotal: '12349.00',
      tax_total: '0.00',
      grand_total: '12300.00',
      rounding_adjustment: '-49.00',
    });
    expect(calc(['1.0000', '12350.00'])).toMatchObject({
      grand_total: '12400.00',
      rounding_adjustment: '50.00',
    });
    expect(calc(['1.0000', '12349.99'])).toMatchObject({ grand_total: '12300.00' });
  });
  it('keeps line amounts at two decimals and sums before rounding', () => {
    const r = calc(['2.5000', '3333.33'], ['1.0000', '0.01']);
    expect(r.lines.map((l) => l.line_total)).toEqual(['8333.33', '0.01']);
    expect(r).toMatchObject({ subtotal: '8333.34', grand_total: '8300.00' });
    expect(r.lines.every((l) => l.tax_amount === '0.00')).toBe(true);
  });
  it('records the business profile and activation, never the DEMO profile', () => {
    expect(calc(['1.0000', '100.00']).profile).toMatchObject({
      calculation_profile: 'NO_TAX_ROUND_100',
      tax_rate_percent: '0.00',
      activation_id: activation.id,
    });
  });
  it('rejects a non-positive quantity', () => {
    expect(() => calc(['0.0000', '100.00'])).toThrow();
  });
});

describe('SIP-03 invoice numbering', () => {
  it('pads {SEQ:4} and keeps plain {SEQ}', () => {
    expect(renderDocumentNumber(salesLiveTemplate('INV'), '7', 'PSR', '202611')).toBe(
      'INV/PSR/202611/0007',
    );
    expect(renderDocumentNumber(salesLiveTemplate('INV'), '12345', 'PSR', '202611')).toBe(
      'INV/PSR/202611/12345',
    );
    expect(renderDocumentNumber('PO-{BR}-{SEQ}', '12', 'A', 'NONE')).toBe('PO-A-12');
  });
  it.each(['{SEQ:0}', '{SEQ:20}', '{SEQ:x}', 'INV/{SEQ:4}/{X}'])('rejects %s', (template) =>
    expect(() => renderDocumentNumber(template, '1', 'BR', 'NONE')).toThrow(),
  );
});

describe('DLV-02 ongkir: ditambahkan ke total, lalu total bayar dibulatkan ke Rp100', () => {
  const withFee = (fee: string, ...lines: [string, string][]) =>
    calculateSalesLiveDraft(
      lines.map(([qty, selling_price]) => ({ qty, selling_price })),
      activation,
      fee,
    );
  it('goods + fee is the payable total; the rounding adjustment covers both', () => {
    expect(withFee('15000.00', ['2.0000', '61250.00'])).toMatchObject({
      subtotal: '122500.00',
      fee_total: '15000.00',
      grand_total: '137500.00',
      rounding_adjustment: '0.00',
    });
    // 12,349 + 1,250 = 13,599 -> 13,600 (+1); the fee itself is never changed.
    expect(withFee('1250.00', ['1.0000', '12349.00'])).toMatchObject({
      fee_total: '1250.00',
      grand_total: '13600.00',
      rounding_adjustment: '1.00',
    });
    // grand_total = subtotal + fee + rounding (the 000031/000035 database equation).
    const r = withFee('7777.77', ['3.0000', '1111.11']);
    const cents = (v: string) => Math.round(Number(v) * 100);
    expect(cents(r.grand_total)).toBe(
      cents(r.subtotal) + cents(r.fee_total) + cents(r.rounding_adjustment),
    );
  });
  it('defaults to Rp0 when no fee is given', () => {
    expect(calc(['1.0000', '100.00']).fee_total).toBe('0.00');
  });
});

describe('DLV-02 resolveDeliveryFee and deliveryFee input', () => {
  it('pickup never carries a fee; delivery keeps the requested or the stored one', () => {
    expect(resolveDeliveryFee('PICKUP', undefined, '5000.00')).toBe('0.00');
    expect(resolveDeliveryFee('PICKUP', '0.00', '0.00')).toBe('0.00');
    expect(() => resolveDeliveryFee('PICKUP', '5000.00', '0.00')).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
    expect(resolveDeliveryFee('DELIVERY', undefined, '5000.00')).toBe('5000.00');
    expect(resolveDeliveryFee('DELIVERY', '0.00', '5000.00')).toBe('0.00');
    expect(resolveDeliveryFee('DELIVERY', '25000.00', '5000.00')).toBe('25000.00');
  });
  it('accepts whole or 2-decimal rupiah and refuses negatives or junk', () => {
    expect(deliveryFee.parse('15000')).toBe('15000.00');
    expect(deliveryFee.parse('0')).toBe('0.00');
    expect(deliveryFee.parse('2500.5')).toBe('2500.50');
    for (const bad of ['-1', '1.234', '01', '15.000', 'abc', '', '12345678901'])
      expect(deliveryFee.safeParse(bad).success).toBe(false);
  });
  it('the DEMO tax profile refuses a fee instead of guessing a tax rule', () => {
    expect(() =>
      calculateSalesDraft(
        [{ qty: '1.0000', selling_price: '100.00' }],
        {
          kind: 'DEMO',
          profile: 'LOCAL024',
        },
        '1000.00',
      ),
    ).toThrow(expect.objectContaining({ code: 'STATE_CONFLICT' }));
  });
});
