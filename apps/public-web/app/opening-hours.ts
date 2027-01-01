import type { PublicBranch } from './catalog-api';

const DAYS = [
  ['MONDAY', 'Senin'],
  ['TUESDAY', 'Selasa'],
  ['WEDNESDAY', 'Rabu'],
  ['THURSDAY', 'Kamis'],
  ['FRIDAY', 'Jumat'],
  ['SATURDAY', 'Sabtu'],
  ['SUNDAY', 'Minggu'],
] as const;
const ZONES: Record<string, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
};

/** Weekly hours in day order; neighbouring days with the same hours share one row. */
export function openingHours(hours: NonNullable<PublicBranch['business_hours']>) {
  const zone = ZONES[hours.timezone] ?? hours.timezone;
  const rows: Array<{ first: string; last: string; time: string }> = [];
  for (const [day, label] of DAYS) {
    const open = hours.weekly[day] ?? [];
    const time = open.length
      ? `${open.map((i) => `${i.open}–${i.close}`.replaceAll(':', '.')).join(', ')} ${zone}`
      : 'Tutup';
    const previous = rows.at(-1);
    if (previous?.time === time) previous.last = label;
    else rows.push({ first: label, last: label, time });
  }
  return rows.map(({ first, last, time }) => ({
    days: first === last ? first : `${first}–${last}`,
    time,
  }));
}
