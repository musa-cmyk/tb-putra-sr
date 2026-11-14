import { describe, expect, it } from 'vitest';
import {
  applyMovementCost,
  roundHalfUp,
  valueOf,
} from '../../src/modules/inventory/inventory-costing.js';

// Scales: quantity ×10^4, cost ×10^6, value ×10^2.
const q = (n: number) => BigInt(Math.round(n * 10_000));
const c = (n: number) => BigInt(Math.round(n * 1_000_000));
const v = (n: number) => BigInt(Math.round(n * 100));

describe('SIP-04 weighted-average cost', () => {
  it('rounds half away from zero', () => {
    expect(roundHalfUp(5n, 2n)).toBe(3n);
    expect(roundHalfUp(-5n, 2n)).toBe(-3n);
    expect(roundHalfUp(4n, 3n)).toBe(1n);
    expect(valueOf(q(3), c(0.333333))).toBe(v(1)); // 0.999999 → 1.00
  });

  it('first receipt sets the average to its cost', () => {
    expect(applyMovementCost({ quantity: 0n, averageCost: null }, q(10), c(1000))).toEqual({
      unitCost: c(1000),
      valueDelta: v(10_000),
      averageCost: c(1000),
    });
  });

  it('a second receipt at a different cost moves the weighted average', () => {
    // 10 × 1.000 + 30 × 2.000 = 70.000 / 40 = 1.750
    const r = applyMovementCost({ quantity: q(10), averageCost: c(1000) }, q(30), c(2000));
    expect(r.averageCost).toBe(c(1750));
    expect(r.valueDelta).toBe(v(60_000));
  });

  it('keeps six-decimal precision with HALF_UP on the average', () => {
    // (3 × 1.00 + 4 × 2.00) / 7 = 1.571428571… → 1.571429
    const r = applyMovementCost({ quantity: q(3), averageCost: c(1) }, q(4), c(2));
    expect(r.averageCost).toBe(1_571_429n);
  });

  it('stock out (sale) is valued at the current average and leaves it unchanged', () => {
    const r = applyMovementCost({ quantity: q(40), averageCost: c(1750) }, -q(5), null);
    expect(r).toEqual({ unitCost: c(1750), valueDelta: -v(8750), averageCost: c(1750) });
  });

  it('stock in without a document cost is valued at the current average', () => {
    const r = applyMovementCost({ quantity: q(40), averageCost: c(1750) }, q(2), null);
    expect(r).toEqual({ unitCost: c(1750), valueDelta: v(3500), averageCost: c(1750) });
  });

  it('a receipt into empty or negative stock resets the average', () => {
    expect(
      applyMovementCost({ quantity: -q(2), averageCost: c(500) }, q(5), c(900)).averageCost,
    ).toBe(c(900));
    expect(applyMovementCost({ quantity: 0n, averageCost: c(500) }, q(5), c(900)).averageCost).toBe(
      c(900),
    );
  });

  it('never guesses an unknown cost', () => {
    // Legacy stock without cost: a costed receipt cannot produce a trustworthy average.
    expect(
      applyMovementCost({ quantity: q(10), averageCost: null }, q(5), c(900)).averageCost,
    ).toBeNull();
    expect(applyMovementCost({ quantity: q(10), averageCost: null }, -q(1), null)).toEqual({
      unitCost: null,
      valueDelta: null,
      averageCost: null,
    });
  });

  it('respects an explicit source value and rejects a zero movement', () => {
    expect(
      applyMovementCost({ quantity: 0n, averageCost: null }, q(3), c(1000), v(2999.99)).valueDelta,
    ).toBe(v(2999.99));
    expect(() => applyMovementCost({ quantity: 0n, averageCost: null }, 0n, null)).toThrow();
  });
});
