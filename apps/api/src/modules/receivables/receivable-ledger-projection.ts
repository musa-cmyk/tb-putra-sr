import { z } from 'zod';
import { scaled } from '../purchasing/purchasing-quantity.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const timestamp = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const moneyDelta = z.string().regex(/^-?(?:0|[1-9]\d{0,16})\.\d{2}$/);
const code = (length: number) =>
  z
    .string()
    .min(1)
    .max(length)
    .refine((value) => value.trim().length > 0);

// A serialized, complete row projection from the trusted canonical reader, not an HTTP DTO.
// Migration 55 has no enum/sign semantics for entry_type or reference_type.
const entrySchema = z
  .object({
    id: uuid,
    company_id: uuid,
    customer_id: uuid,
    posting_id: uuid,
    sequence_no: z.number().int().min(1).max(2147483647),
    occurred_at: timestamp,
    created_at: timestamp,
    created_by: uuid,
    sales_invoice_id: uuid.nullable(),
    payment_allocation_id: uuid.nullable(),
    entry_type: code(24),
    amount_delta: moneyDelta,
    due_date: z.string().date().nullable(),
    reference_type: code(48),
    reference_id: uuid,
  })
  .strict();
const snapshotSchema = z
  .object({
    source_state: z.literal('COMPLETE'),
    company_id: uuid,
    customer_id: uuid,
    as_of: timestamp,
    expected_entry_count: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    entries: z.array(entrySchema),
  })
  .strict();
const stateSchema = z.object({
  source_state: z.enum(['COMPLETE', 'INCOMPLETE', 'UNAVAILABLE']),
});

export type ReceivableLedgerSnapshot = z.input<typeof snapshotSchema>;
export type ReceivableProjectionUnknownReason =
  | 'SOURCE_UNAVAILABLE'
  | 'SOURCE_INCOMPLETE'
  | 'INVALID_SNAPSHOT'
  | 'COUNT_MISMATCH'
  | 'SCOPE_MISMATCH'
  | 'DUPLICATE_ENTRY'
  | 'ZERO_DELTA'
  | 'SNAPSHOT_TIME_MISMATCH'
  | 'RECONCILIATION_MISMATCH';
type UnknownProjection = Readonly<{
  status: 'UNKNOWN';
  reason: ReceivableProjectionUnknownReason;
}>;
type InvoiceBalance = Readonly<{
  sales_invoice_id: string;
  balance: string;
  entry_count: number;
}>;
export type ReceivableLedgerProjection =
  | UnknownProjection
  | Readonly<{
      status: 'KNOWN';
      basis: 'SIGNED_LEDGER_SNAPSHOT_ONLY';
      company_id: string;
      customer_id: string;
      as_of: string;
      balance: string;
      entry_count: number;
      invoices: readonly InvoiceBalance[];
      unassigned: Readonly<{ balance: string; entry_count: number }>;
      reconciliation: Readonly<{
        ledger_total: string;
        invoice_total: string;
        unassigned_total: string;
        difference: string;
        balanced: true;
        grouped_entry_count: number;
      }>;
    }>;

const unknown = (reason: ReceivableProjectionUnknownReason): UnknownProjection => ({
  status: 'UNKNOWN',
  reason,
});
// SUM(numeric) may exceed a single numeric(19,2) row. Keep the exact result;
// this is not a value to persist into a bounded cache without further validation.
const amount = (cents: bigint) => {
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
};

/**
 * BR-03.08 / BR-05.12: arithmetic over a caller-attested complete snapshot only.
 * No IO, wall clock, policy, credit decision, auth or reader is invoked here.
 * as_of describes capture time, not an invented economic-date/aging filter.
 */
export function reconstructReceivableLedger(raw: unknown): ReceivableLedgerProjection {
  const state = stateSchema.safeParse(raw);
  if (!state.success) return unknown('INVALID_SNAPSHOT');
  if (state.data.source_state === 'UNAVAILABLE') return unknown('SOURCE_UNAVAILABLE');
  if (state.data.source_state === 'INCOMPLETE') return unknown('SOURCE_INCOMPLETE');
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) return unknown('INVALID_SNAPSHOT');
  const snapshot = parsed.data;
  if (snapshot.expected_entry_count !== snapshot.entries.length) return unknown('COUNT_MISMATCH');

  const ids = new Set<string>();
  const positions = new Set<string>();
  const invoices = new Map<string, { balance: bigint; entry_count: number }>();
  let total = 0n,
    unassigned = 0n,
    unassignedCount = 0;
  for (const entry of snapshot.entries) {
    if (entry.company_id !== snapshot.company_id || entry.customer_id !== snapshot.customer_id)
      return unknown('SCOPE_MISMATCH');
    if (entry.created_at > snapshot.as_of) return unknown('SNAPSHOT_TIME_MISMATCH');
    const position = `${entry.posting_id}:${entry.sequence_no}`;
    if (ids.has(entry.id) || positions.has(position)) return unknown('DUPLICATE_ENTRY');
    ids.add(entry.id);
    positions.add(position);
    const delta = scaled(entry.amount_delta, 2);
    if (delta === 0n) return unknown('ZERO_DELTA');
    total += delta;
    if (entry.sales_invoice_id === null) {
      unassigned += delta;
      unassignedCount++;
    } else {
      const group = invoices.get(entry.sales_invoice_id) ?? { balance: 0n, entry_count: 0 };
      group.balance += delta;
      group.entry_count++;
      invoices.set(entry.sales_invoice_id, group);
    }
  }

  const ordered = [...invoices].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const invoiceTotal = ordered.reduce((sum, [, group]) => sum + group.balance, 0n);
  const groupedCount = ordered.reduce(
    (count, [, group]) => count + group.entry_count,
    unassignedCount,
  );
  const difference = total - invoiceTotal - unassigned;
  if (difference !== 0n || groupedCount !== snapshot.entries.length)
    return unknown('RECONCILIATION_MISMATCH');
  return {
    status: 'KNOWN',
    basis: 'SIGNED_LEDGER_SNAPSHOT_ONLY',
    company_id: snapshot.company_id,
    customer_id: snapshot.customer_id,
    as_of: snapshot.as_of,
    balance: amount(total),
    entry_count: snapshot.entries.length,
    invoices: ordered.map(([id, group]) => ({
      sales_invoice_id: id,
      balance: amount(group.balance),
      entry_count: group.entry_count,
    })),
    unassigned: { balance: amount(unassigned), entry_count: unassignedCount },
    reconciliation: {
      ledger_total: amount(total),
      invoice_total: amount(invoiceTotal),
      unassigned_total: amount(unassigned),
      difference: amount(difference),
      balanced: true,
      grouped_entry_count: groupedCount,
    },
  };
}
