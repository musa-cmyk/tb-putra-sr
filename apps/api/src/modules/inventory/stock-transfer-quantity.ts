const QUANTITY_SCALE = 4;
const MAX_QUANTITY_COEFFICIENT = 9_999_999_999_999_999_999n;
const EXACT_QUANTITY = /^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u;

function coefficient(value: string): bigint {
  const normalized = value.trim();
  if (!EXACT_QUANTITY.test(normalized)) {
    throw new RangeError('Transfer quantity must be an exact decimal string with up to 4 decimals');
  }

  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [integer = '0', fraction = ''] = unsigned.split('.');
  const result = BigInt(`${negative ? '-' : ''}${integer}${fraction.padEnd(QUANTITY_SCALE, '0')}`);
  const absolute = result < 0n ? -result : result;
  if (absolute > MAX_QUANTITY_COEFFICIENT) {
    throw new RangeError('Transfer quantity exceeds numeric(19,4)');
  }
  return result;
}

function format(coefficientValue: bigint): string {
  const negative = coefficientValue < 0n;
  const absolute = negative ? -coefficientValue : coefficientValue;
  if (absolute > MAX_QUANTITY_COEFFICIENT) {
    throw new RangeError('Transfer quantity exceeds numeric(19,4)');
  }
  const digits = absolute.toString().padStart(QUANTITY_SCALE + 1, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -QUANTITY_SCALE)}.${digits.slice(-QUANTITY_SCALE)}`;
}

export function isPositiveTransferQuantity(value: string): boolean {
  try {
    return coefficient(value) > 0n;
  } catch {
    return false;
  }
}

export function isZeroTransferQuantity(value: string): boolean {
  return coefficient(value) === 0n;
}

export function sumTransferQuantities(values: readonly string[]): string {
  return format(values.reduce((total, value) => total + coefficient(value), 0n));
}

export function subtractTransferQuantities(left: string, right: string): string {
  return format(coefficient(left) - coefficient(right));
}

export function transferQuantitiesEqual(left: string, right: string): boolean {
  return coefficient(left) === coefficient(right);
}
