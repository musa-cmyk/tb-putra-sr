import { describe, expect, it } from 'vitest';
import {
  assertCurrentManualProposal,
  freezeManualSnapshot,
  manualNetAmounts,
  manualProposalHash,
  manualQuantity,
  moneyCents,
} from '../../src/modules/pricing/manual-price.contract.js';
describe('K-PRC-02 exact net-price and immutable proposal boundary', () => {
  it.each([
    ['100.25', '80.05', '1.0000', '10.00', '10.20', '80.050000', false],
    ['100.25', '80.05', '1.0000', '10.00', '10.21', '80.040000', true],
    ['0.01', '0.01', '0.0001', '0.00', '0.00', '0.000001', false],
    ['100.25', '80.05', '0.5000', '5.00', '5.10', '40.025000', false],
    ['100.25', '80.05', '0.5000', '5.00', '5.11', '40.015000', true],
    [
      '12345678901234567.89',
      '12345678901234567.89',
      '1.0000',
      '0.00',
      '0.00',
      '12345678901234567.890000',
      false,
    ],
  ])(
    'compares exact line net/floor without rounding (%s,%s,%s,%s,%s)',
    (price, floor, qty, line, invoice, net, below) => {
      expect(manualNetAmounts(price, floor, qty, line, invoice)).toMatchObject({
        net_amount: net,
        below_floor: below,
      });
    },
  );
  it('rejects negative net after either discount stage', () => {
    expect(() => manualNetAmounts('10.00', '1.00', '1.0000', '10.01', '0.00')).toThrow();
    expect(() => manualNetAmounts('10.00', '1.00', '1.0000', '9.00', '1.01')).toThrow();
  });
  it.each(['1.1', '01.00', '-1.00', '1e2', 'NaN', '100000000000000000.00', '0.001'])(
    'rejects invalid/overflow money %s',
    (value) => {
      expect(() => moneyCents(value)).toThrow();
    },
  );
  it.each(['0.0000', '1', '-1.0000', '1.00001', '1000000000000000.0000'])(
    'rejects invalid quantity %s',
    (value) => {
      expect(() => manualQuantity.parse(value)).toThrow();
    },
  );
  it('hashes canonical key order but keeps material array order and exact decimals', () => {
    expect(manualProposalHash({ a: '1.00', b: { x: 1, y: 2 } })).toBe(
      manualProposalHash({ b: { y: 2, x: 1 }, a: '1.00' }),
    );
    expect(manualProposalHash({ a: '1.00' })).not.toBe(manualProposalHash({ a: '1.01' }));
    expect(manualProposalHash([1, 2])).not.toBe(manualProposalHash([2, 1]));
  });
  it('freezes nested evidence and rejects changed/invalid proposal fingerprints', () => {
    const value = freezeManualSnapshot({ price: { amount: '1.00' }, roles: ['opaque-role'] });
    expect(Object.isFrozen(value.price)).toBe(true);
    expect(Object.isFrozen(value.roles)).toBe(true);
    expect(() => {
      value.price.amount = '2.00';
    }).toThrow();
    const hash = manualProposalHash(value);
    expect(() => assertCurrentManualProposal(hash, hash)).not.toThrow();
    expect(() => assertCurrentManualProposal(hash, manualProposalHash({}))).toThrow();
    expect(() => assertCurrentManualProposal('client-approval', hash)).toThrow();
  });
});
