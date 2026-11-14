import { z } from 'zod';

const days = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
] as const;
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const intervals = z
  .array(z.object({ open: time, close: time }).strict())
  .max(24)
  .superRefine((rows, ctx) => {
    const sorted = [...rows].sort((a, b) => a.open.localeCompare(b.open));
    for (let i = 0; i < sorted.length; i++) {
      const row = sorted[i]!;
      if (row.open >= row.close || (i > 0 && sorted[i - 1]!.close > row.open))
        ctx.addIssue({
          code: 'custom',
          message: 'Jam tidak boleh tumpang tindih atau melewati tengah malam.',
        });
    }
  });
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(value + 'T00:00:00Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
export const hoursSchema = z
  .object({
    timezone: z
      .string()
      .max(64)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      }),
    weekly: z
      .object(
        Object.fromEntries(days.map((day) => [day, intervals])) as Record<
          (typeof days)[number],
          typeof intervals
        >,
      )
      .strict(),
    holiday_overrides: z
      .array(
        z
          .object({
            date,
            closed: z.boolean(),
            label: z.string().trim().min(1).max(160),
            intervals: intervals.optional(),
          })
          .strict()
          .refine((row) =>
            row.closed
              ? row.intervals === undefined || row.intervals.length === 0
              : row.intervals !== undefined,
          ),
      )
      .max(366),
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.holiday_overrides.map((row) => row.date)).size ===
      value.holiday_overrides.length,
  );

export function openingStatus(
  value: unknown,
  now = new Date(),
): 'OPEN' | 'CLOSED' | 'CONTACT_STORE' {
  const parsed = hoursSchema.safeParse(value);
  if (!parsed.success || Number.isNaN(now.getTime())) return 'CONTACT_STORE';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: parsed.data.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)!.value;
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  const override = parsed.data.holiday_overrides.find((row) => row.date === today);
  if (override?.closed) return 'CLOSED';
  const schedule =
    override?.intervals ??
    parsed.data.weekly[get('weekday').toUpperCase() as (typeof days)[number]];
  const clock = `${get('hour')}:${get('minute')}`;
  return schedule.some((row) => row.open <= clock && clock < row.close) ? 'OPEN' : 'CLOSED';
}

export function whatsappDestination(value: unknown): string | null {
  return typeof value === 'string' && /^\+?[1-9]\d{7,14}$/.test(value)
    ? value.replace(/^\+/, '')
    : null;
}

export function inquiryUrl(destination: unknown, text: string): string | null {
  const number = whatsappDestination(destination);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(text)}` : null;
}

// No configured allowlist is available in this slice. Never forward a raw map URL.
export function safePublicText(value: unknown, maximum: number): string | null {
  return typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximum &&
    !Array.from(value).some((character) => character.charCodeAt(0) <= 31)
    ? value.trim()
    : null;
}
