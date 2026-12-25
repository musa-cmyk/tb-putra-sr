/** People type "2,5"; the server wants "2.5". Nothing else about the number is changed. */
export function typedQuantity(raw: string): string {
  const value = raw.trim();
  return /^-?\d+,\d+$/.test(value) ? value.replace(',', '.') : value;
}

const exact = /^(-?)(\d+)(?:\.(\d{1,4}))?$/;

function scaled(value: string): bigint | null {
  const match = exact.exec(value);
  if (!match) return null;
  const units = BigInt(match[2]! + (match[3] ?? '').padEnd(4, '0'));
  return match[1] ? -units : units;
}

/** Exact `counted - system` with four decimals; null while the typed value is not a number yet. */
export function quantityDifference(counted: string, system: string): string | null {
  const left = scaled(counted);
  const right = scaled(system);
  if (left === null || right === null) return null;
  const value = left - right;
  const digits = (value < 0n ? -value : value).toString().padStart(5, '0');
  return `${value < 0n ? '-' : ''}${digits.slice(0, -4)}.${digits.slice(-4)}`;
}
