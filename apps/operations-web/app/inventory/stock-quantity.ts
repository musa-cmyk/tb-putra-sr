import type { Locale } from '../lib/i18n';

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

/**
 * A minimum as people type it: "1.000" is a thousand and "2,5" two and a half in Indonesian, the
 * other way round in English. Empty = 0 (not watched). Null = not a quantity.
 */
export function typedMinimum(raw: string, locale: Locale): string | null {
  const value = raw.trim();
  if (!value) return '0';
  const [group, decimal] = locale === 'en-US' ? [',', '.'] : ['.', ','];
  const plain = new RegExp(`^\\d{1,3}(\\${group}\\d{3})+(\\${decimal}\\d{1,4})?$`).test(value)
    ? value.replaceAll(group, '').replace(decimal, '.')
    : value.replace(',', '.');
  return /^\d{1,15}(\.\d{1,4})?$/.test(plain) ? plain : null;
}

/** "1000.0000" -> "1000", "2.5000" -> "2,5": ready to edit, 0 shown as an empty box. */
export function editableMinimum(value: string, locale: Locale): string {
  const [whole = '', fraction = ''] = value.split('.');
  const rest = fraction.replace(/0+$/, '');
  if (!rest && /^0*$/.test(whole)) return '';
  return rest ? `${whole}${locale === 'en-US' ? '.' : ','}${rest}` : whole;
}
