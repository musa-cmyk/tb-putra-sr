import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest } from '../../lib/api';

export type CashOpeningBody = components['schemas']['CashSessionOpenRequest'];
export type CashOpeningReceipt = components['schemas']['CashSessionOpened'];
export type CashOpeningIntent = Readonly<{ key: string; body: Readonly<CashOpeningBody> }>;

// No Number/parseFloat conversion: decimal(19,2) can exceed Number's exact range.
export function openingAmount(raw: string): string | null {
  const value = raw.trim();
  const match = /^(0|[1-9]\d{0,16})(?:[.,](\d{1,2}))?$/.exec(value);
  return match ? `${match[1]}.${(match[2] ?? '').padEnd(2, '0')}` : null;
}

const uuid = z.string().uuid();
const money = z.string().regex(/^(0|[1-9]\d{0,16})\.\d{2}$/);
const receiptSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    document_no: z.string().min(1).max(64),
    status: z.literal('OPEN'),
    version_no: z.literal(1),
    opened_at: z.string().datetime(),
    opening_amount: money,
    expected_amount_cache: money,
    actual_amount_cache: z.null(),
    variance_amount_cache: z.null(),
    closed_at: z.null(),
    closed_by: z.null(),
    reopen_count: z.literal(0),
  })
  .strict();

export function openingReceipt(
  value: unknown,
  origin: { branch: string; counter: string; user: string; amount: string },
): CashOpeningReceipt | null {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success) return null;
  const row = parsed.data;
  return row.branch_id.toLowerCase() === origin.branch.toLowerCase() &&
    row.counter_id.toLowerCase() === origin.counter.toLowerCase() &&
    row.cashier_id.toLowerCase() === origin.user.toLowerCase() &&
    row.opening_amount === origin.amount &&
    row.expected_amount_cache === origin.amount
    ? row
    : null;
}

export function openCashSession(
  context: { accessToken: string; companyId: string },
  intent: CashOpeningIntent,
) {
  // Runtime data is validated before presenting an opening receipt to the cashier.
  return apiRequest<unknown>('/api/v1/cash-sessions', {
    ...context,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}

export function cashOpeningScope(
  context: { company_id: string; branch_id: string | null; counter_id: string | null },
  scopes: ReadonlyArray<{ scope_type: string; scope_id: string; effect: 'ALLOW' | 'DENY' }>,
) {
  const matches = (scope: (typeof scopes)[number]) =>
    (scope.scope_type === 'COMPANY' && scope.scope_id === context.company_id) ||
    (scope.scope_type === 'BRANCH' && scope.scope_id === context.branch_id) ||
    (scope.scope_type === 'COUNTER' && scope.scope_id === context.counter_id);
  return (
    scopes.some((s) => s.effect === 'ALLOW' && matches(s)) &&
    !scopes.some((s) => s.effect === 'DENY' && matches(s))
  );
}
