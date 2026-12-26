// PRICE-NAME-01: people type and read prices as "72.000" or "72.000,50"; the server keeps the exact
// "72000.00" text. Text only, so a price never passes through floating-point numbers.

/** The exact server value, or null when the typed text is not a price. */
export function typedPrice(raw: string): string | null {
  const text = raw.trim().replace(/^Rp\s*/i, '');
  if (/^(?:0|[1-9]\d{0,16})\.\d{2}$/.test(text)) return text;
  const match = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const whole = match[1]!.replaceAll('.', '').replace(/^0+(?=\d)/, '');
  return whole.length > 17 ? null : `${whole}.${(match[2] ?? '').padEnd(2, '0')}`;
}

/** "72000.00" -> "72.000"; "100.25" -> "100,25". Other text is returned unchanged. */
export function shownPrice(value: string | undefined): string {
  const match = /^(\d+)\.(\d{2})$/.exec(value ?? '');
  if (!match) return value ?? '';
  const whole = match[1]!.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return match[2] === '00' ? whole : `${whole},${match[2]}`;
}

/** Tomorrow at 07.00, as the value of a datetime-local field. */
export function tomorrowMorning(now = new Date()): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}T07:00:00`;
}
