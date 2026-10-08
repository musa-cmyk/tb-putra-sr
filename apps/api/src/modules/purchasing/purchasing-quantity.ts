import { AppError } from '../../common/contracts.js';

export function scaled(value: string, scale: number): bigint {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
    throw AppError.validation('quantity', 'DECIMAL_REQUIRED', 'Exact decimal string is required');
  }
  const negative = value.startsWith('-');
  const [integer = '0', fraction = ''] = value.replace(/^-/, '').split('.');
  if (fraction.length > scale || integer.length + scale > 19) {
    throw AppError.validation(
      'quantity',
      'PRECISION_EXCEEDED',
      'Canonical decimal precision exceeded',
    );
  }
  return BigInt(integer + fraction.padEnd(scale, '0')) * (negative ? -1n : 1n);
}

export function formatted(value: bigint, scale: number): string {
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  if (digits.length > 19)
    throw AppError.validation('quantity', 'PRECISION_EXCEEDED', 'Decimal overflow');
  return scale ? `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}` : `${sign}${digits}`;
}

export function decimal(value: string, scale: number, positive = false): string {
  const result = scaled(value, scale);
  if (positive ? result <= 0n : result < 0n) {
    throw AppError.validation('quantity', 'INVALID_SIGN', 'Quantity/value has an invalid sign');
  }
  return formatted(result, scale);
}

export function exactProduct(
  left: string,
  leftScale: number,
  right: string,
  rightScale: number,
  resultScale: number,
): string {
  const product = scaled(left, leftScale) * scaled(right, rightScale);
  const divisor = 10n ** BigInt(leftScale + rightScale - resultScale);
  if (product % divisor !== 0n) {
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'An effective rounding policy is required for this value',
    );
  }
  return formatted(product / divisor, resultScale);
}

export function add(left: string, right: string, scale = 4): string {
  return formatted(scaled(left, scale) + scaled(right, scale), scale);
}

export function subtract(left: string, right: string, scale = 4): string {
  return formatted(scaled(left, scale) - scaled(right, scale), scale);
}

export function remainingReversible(accepted: string, reversed: string, disposed: string): string {
  const remaining = scaled(accepted, 4) - scaled(reversed, 4) - scaled(disposed, 4);
  if (remaining < 0n)
    throw new AppError(409, 'STATE_CONFLICT', 'Receipt correction evidence is inconsistent');
  return formatted(remaining, 4);
}

export function assertReversible(requested: string, remaining: string): void {
  if (scaled(requested, 4) <= 0n || scaled(requested, 4) > scaled(remaining, 4)) {
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'Reversal exceeds remaining reversible accepted quantity',
    );
  }
}

export function receivingState(
  ordered: string,
  received: string,
): 'APPROVED' | 'PARTIAL_RECEIVED' | 'RECEIVED' {
  if (scaled(received, 4) < 0n)
    throw new AppError(409, 'STATE_CONFLICT', 'PO receipt progress is inconsistent');
  return scaled(received, 4) === 0n
    ? 'APPROVED'
    : scaled(received, 4) < scaled(ordered, 4)
      ? 'PARTIAL_RECEIVED'
      : 'RECEIVED';
}
