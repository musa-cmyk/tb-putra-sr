// SIP-04 (Owner decision 2026-11-14): perpetual weighted-average cost per SKU per stock
// location, kept on stock_balances.average_cost. Pure bigint arithmetic, no floating point.
//   quantity  scale 4  (numeric(19,4))
//   unit cost scale 6  (numeric(19,6))
//   value     scale 2  (numeric(19,2))
// An unknown cost stays unknown (null); it is never guessed.

export interface CostState {
  /** On-hand quantity before this movement, scale 4. */
  quantity: bigint;
  /** Average cost before this movement, scale 6; null when unknown. */
  averageCost: bigint | null;
}

export interface CostedMovement {
  /** Cost written on the ledger row, scale 6; null when unknown. */
  unitCost: bigint | null;
  /** Signed value written on the ledger row, scale 2; null when unknown. */
  valueDelta: bigint | null;
  /** Average cost after this movement, scale 6; null when unknown. */
  averageCost: bigint | null;
}

/** Rounds a signed rational half away from zero (HALF_UP on magnitude). */
export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('denominator must be positive');
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const rounded = (magnitude * 2n + denominator) / (denominator * 2n);
  return negative ? -rounded : rounded;
}

/** qty (scale 4) × cost (scale 6) → value (scale 2), HALF_UP. */
export function valueOf(quantity: bigint, unitCost: bigint): bigint {
  return roundHalfUp(quantity * unitCost, 100_000_000n);
}

/**
 * Applies one ledger movement to the cost state.
 * @param delta signed base quantity, scale 4 (positive = stock in)
 * @param explicitCost cost supplied by the source document (e.g. purchase receipt), scale 6
 * @param explicitValue value supplied by the source document, scale 2 (kept as given)
 */
export function applyMovementCost(
  state: CostState,
  delta: bigint,
  explicitCost: bigint | null,
  explicitValue: bigint | null = null,
): CostedMovement {
  if (delta === 0n) throw new RangeError('movement quantity must be non-zero');
  const current = state.averageCost;
  if (delta < 0n) {
    // Stock out is valued at the source document cost when given, otherwise at the average.
    const unitCost = explicitCost ?? current;
    return {
      unitCost,
      valueDelta: explicitValue ?? (unitCost === null ? null : valueOf(delta, unitCost)),
      averageCost: current,
    };
  }
  if (explicitCost === null) {
    // Stock in without a document cost (e.g. adjustment) is valued at the current average.
    return {
      unitCost: current,
      valueDelta: explicitValue ?? (current === null ? null : valueOf(delta, current)),
      averageCost: current,
    };
  }
  const valueDelta = explicitValue ?? valueOf(delta, explicitCost);
  let averageCost: bigint | null;
  if (state.quantity <= 0n) averageCost = explicitCost;
  else if (current === null) averageCost = null;
  else
    averageCost = roundHalfUp(
      state.quantity * current + delta * explicitCost,
      state.quantity + delta,
    );
  return { unitCost: explicitCost, valueDelta, averageCost };
}
