import { describe, expect, it } from 'vitest';
import {
  assertReversible,
  decimal,
  exactProduct,
  remainingReversible,
  receivingState,
} from '../../src/modules/purchasing/purchasing-quantity.js';
import { renderDocumentNumber } from '../../src/modules/purchasing/document-number.service.js';
import { receiptPolicySchema } from '../../src/modules/purchasing/sku-receipt-policy.service.js';
import { reversalSchema } from '../../src/modules/purchasing/purchasing.schemas.js';
describe('F4 exact quantity and configuration boundary', () => {
  it('uses canonical base conversion with no binary floating point', () =>
    expect(exactProduct('1', 4, '12.00000000', 8, 4)).toBe('12.0000'));
  it('subtracts committed reversals and physical returns exactly', () =>
    expect(remainingReversible('10', '2', '3')).toBe('5.0000'));
  it.each(['0', '-1', '6'])('rejects invalid reversal %s when remainder is 5', (value) =>
    expect(() => assertReversible(value, '5')).toThrow(),
  );
  it('accepts full remaining quantity through same invariant', () =>
    expect(() => assertReversible('5', '5')).not.toThrow());
  it.each([
    ['10', '8', 'PARTIAL_RECEIVED'],
    ['10', '10', 'RECEIVED'],
    ['10', '0', 'APPROVED'],
  ])('recomputes locked receiving state %s/%s', (ordered, received, state) =>
    expect(receivingState(ordered, received)).toBe(state),
  );
  it('rejects decimal precision loss without choosing rounding', () =>
    expect(() => exactProduct('0.0001', 4, '0.01', 2, 2)).toThrow('rounding policy'));
  it.each(['NaN', '1e3', '1.00001', '-1'])('rejects non-canonical quantity %s', (value) =>
    expect(() => decimal(value, 4, true)).toThrow(),
  );
  it('renders only explicitly configured sequence template', () =>
    expect(renderDocumentNumber('LOCAL-UAT-{BR}-{SEQ}', '12', 'TEST', 'NONE')).toBe(
      'LOCAL-UAT-TEST-12',
    ));
  it.each(['{RANDOM}', 'PO', '{SEQ}-{UNKNOWN}'])(
    'fails unsupported numbering template %s',
    (template) => expect(() => renderDocumentNumber(template, '1', 'BR', 'NONE')).toThrow(),
  );
  it('reversal schema rejects SKU/location override fields', () => {
    const id = '77000000-0000-4000-8000-000000000001';
    expect(
      reversalSchema.safeParse({
        reason_code_id: id,
        reason: 'Correction',
        lines: [{ goods_receipt_item_id: id, quantity_base: '1', stock_location_id: id }],
      }).success,
    ).toBe(false);
  });
  it.each([
    {},
    { batch_required: false },
    { expiry_required: false },
    { batch_required: null, expiry_required: false },
  ])('policy never fills omitted boolean flags', (flags) =>
    expect(
      receiptPolicySchema.safeParse({
        ...flags,
        effective_from: '2020-01-01T00:00:00Z',
        effective_to: null,
      }).success,
    ).toBe(false),
  );
  it('explicit false/false is an authorized policy shape', () =>
    expect(
      receiptPolicySchema.parse({
        batch_required: false,
        expiry_required: false,
        effective_from: '2020-01-01T00:00:00Z',
        effective_to: null,
      }),
    ).toMatchObject({ batch_required: false, expiry_required: false }));
});
