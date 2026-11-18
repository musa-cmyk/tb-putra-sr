'use client';

import type { Locale } from '../lib/i18n';
import { useLocale } from '../lib/i18n';

// UI-POLISH-2 (Owner feedback 2026-11-18): stock quantities are shown the way people read them
// ("1.000" instead of "1000.0000"). Presentation only: the canonical decimal string is never
// rounded or turned into a JavaScript Number; only trailing zeros of the fraction are dropped and
// the whole part is grouped. The exact canonical value stays available as the title.
const CANONICAL = /^(-?)(\d{1,30})(?:\.(\d{1,12}))?$/;

export function formatQuantity(value: string, locale: Locale): string {
  const match = CANONICAL.exec(value);
  if (!match) return value;
  const sign = match[1] ?? '';
  const whole = match[2]!.replace(/^0+(?=\d)/, '');
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  const group = locale === 'en-US' ? ',' : '.';
  const decimal = locale === 'en-US' ? '.' : ',';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const isZero = /^0$/.test(whole) && fraction === '';
  return (isZero ? '' : sign) + grouped + (fraction ? decimal + fraction : '');
}

export function Quantity({ value }: { value: string }) {
  const { locale } = useLocale();
  return (
    <span className="quantity mono" title={value}>
      {formatQuantity(value, locale)}
    </span>
  );
}
