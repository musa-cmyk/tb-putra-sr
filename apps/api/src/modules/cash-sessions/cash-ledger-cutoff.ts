import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';

const uuid = z.string().uuid();
const money = z.string().regex(/^-?(0|[1-9]\d{0,16})\.\d{2}$/);
export const physicalCashAmount = money.refine((v) => !v.startsWith('-'));
const entry = z
  .object({
    id: uuid,
    company_id: uuid,
    cash_session_id: uuid,
    posting_id: uuid,
    sequence_no: z.number().int().positive(),
    occurred_at: z.string().datetime(),
    created_at: z.string().datetime(),
    created_by: uuid,
    movement_type: z
      .string()
      .min(1)
      .max(24)
      .refine((v) => v !== 'OPENING_FLOAT'),
    amount_delta: money.refine((v) => cashCents(v) !== 0n),
    reference_type: z.string().min(1).max(48),
    reference_id: uuid,
    reason_code_id: uuid.nullable(),
    attachment_id: uuid.nullable(),
  })
  .strict();
// Technical bound, not a partial-success page. Above it the entire capture is unavailable.
export const CASH_CUTOFF_MAX_ENTRIES = 10_000;
export const cashBasisSchema = z
  .object({
    format: z.literal('cash-ledger-cutoff-v1'),
    company_id: uuid,
    cash_session_id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    session_version: z.number().int().positive(),
    opening_amount: physicalCashAmount,
    captured_at: z.string().datetime(),
    entries: z.array(entry).max(CASH_CUTOFF_MAX_ENTRIES),
    coverage: z.literal('CASH_LEDGER_ONLY'),
    source_reconciliation: z.literal('UNAVAILABLE'),
  })
  .strict();
export type CashBasis = z.output<typeof cashBasisSchema>;
const unavailable = () =>
  new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Canonical cash cutoff is unavailable');

export function cashCents(value: string): bigint {
  if (!/^-?(0|[1-9]\d{0,16})\.\d{2}$/.test(value)) throw unavailable();
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction] = unsigned.split('.');
  const result = BigInt(whole!) * 100n + BigInt(fraction!);
  return negative ? -result : result;
}
export function cashDecimal(value: bigint): string {
  if (value < -9999999999999999999n || value > 9999999999999999999n) throw unavailable();
  const n = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
}
// Mathematical assessment only: never an authority, approval, close permission or source proof.
export function assessCashVariance(actual: string, expected: string) {
  if (!physicalCashAmount.safeParse(actual).success) throw unavailable();
  const variance = cashCents(actual) - cashCents(expected);
  return {
    variance_amount: cashDecimal(variance),
    classification: variance === 0n ? ('BALANCED' as const) : ('APPROVAL_REQUIRED' as const),
    reason_required: variance !== 0n,
    independent_approval_required: variance !== 0n,
  };
}
export function reconstructCashCutoff(input: unknown) {
  const parsed = cashBasisSchema.safeParse(input);
  if (!parsed.success) throw unavailable();
  const basis = parsed.data;
  let total = cashCents(basis.opening_amount);
  const ids = new Set<string>(),
    postings = new Set<string>();
  for (const row of basis.entries) {
    const posting = `${row.posting_id}:${row.sequence_no}`;
    if (
      row.company_id !== basis.company_id ||
      row.cash_session_id !== basis.cash_session_id ||
      ids.has(row.id) ||
      postings.has(posting) ||
      new Date(row.created_at).getTime() > new Date(basis.captured_at).getTime()
    )
      throw unavailable();
    ids.add(row.id);
    postings.add(posting);
    total += cashCents(row.amount_delta);
  }
  // Canonical order makes the hash independent of result/JSON object insertion order.
  basis.entries.sort(
    (a, b) =>
      a.posting_id.localeCompare(b.posting_id) ||
      a.sequence_no - b.sequence_no ||
      a.id.localeCompare(b.id),
  );
  return {
    basis,
    basis_hash: createHash('sha256').update(JSON.stringify(basis)).digest('hex'),
    cash_ledger_amount: cashDecimal(total),
    entry_count: basis.entries.length,
    close_eligible: false as const,
    closing_status: 'BLOCKED' as const,
  };
}
