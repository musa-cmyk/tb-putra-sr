import type { Locale } from '../../lib/i18n';
const integers = {
  'id-ID': new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }),
  'en-US': new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }),
};
// Presentasi saja: pecahan canonical dipertahankan tanpa pembulatan/Number.
export function formatSalesDecimal(value: string, locale: Locale): string {
  const match = /^(-?)(\d{1,19})(?:\.(\d{1,8}))?$/.exec(value);
  if (!match) throw new Error('Invalid canonical decimal');
  return (
    match[1] +
    integers[locale].format(BigInt(match[2]!)) +
    (match[3] === undefined ? '' : (locale === 'id-ID' ? ',' : '.') + match[3])
  );
}
