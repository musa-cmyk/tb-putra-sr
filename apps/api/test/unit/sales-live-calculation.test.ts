import { describe, expect, it } from 'vitest';
import { calculateSalesLiveDraft } from '../../src/modules/sales/sales-draft-calculation.js';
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
