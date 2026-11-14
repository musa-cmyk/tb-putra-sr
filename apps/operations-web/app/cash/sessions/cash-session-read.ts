import { z } from 'zod';
import { ApiError, apiRequest } from '../../lib/api';
import { cashOpeningScope } from './cash-session-api';

export const cashStatuses = ['OPEN', 'CLOSING', 'PENDING_APPROVAL', 'CLOSED', 'REOPENED'] as const;
export type CashFilters = {
  branch_id: string;
  counter_id: string;
  cashier_id: string;
  status: string;
};
export const emptyCashFilters: CashFilters = {
  branch_id: '',
  counter_id: '',
  cashier_id: '',
  status: '',
};
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const money = z.string().regex(/^-?(0|[1-9]\d{0,16})\.\d{2}$/);
const header = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    document_no: z.string().min(1).max(64),
    status: z.enum(cashStatuses),
    version_no: z.number().int().positive(),
    opened_at: z.string().datetime(),
    opening_amount: money.refine((value) => !value.startsWith('-')),
    expected_amount_cache: money,
    actual_amount_cache: money.nullable(),
    variance_amount_cache: money.nullable(),
    closed_at: z.string().datetime().nullable(),
    closed_by: uuid.nullable(),
    reopen_count: z.number().int().nonnegative(),
  })
  .strict();
export type CashHeader = z.output<typeof header>;
const meta = z.object({
  request_id: z.string().min(1),
  data_as_of: z.string().datetime(),
  freshness_status: z.literal('CURRENT'),
  coverage: z.literal('HEADER_ONLY'),
  reconciliation_status: z.literal('UNAVAILABLE'),
});
const page = z.object({
  data: z.array(header).max(25),
  meta: meta.extend({
    next_cursor: z.string().min(1).max(2048).nullable(),
    page_size: z.number().int().min(0).max(25),
  }),
});
const detail = z.object({ data: header, meta });
export type CashAuthority = {
  accessToken: string;
  companyId: string;
  scopes: ReadonlyArray<{ scope_type: string; scope_id: string; effect: 'ALLOW' | 'DENY' }>;
};
export function validCashSessionId(value: string) {
  return uuid.safeParse(value).success;
}
export function validCashFilters(filters: CashFilters) {
  return (
    [filters.branch_id, filters.counter_id, filters.cashier_id].every(
      (v) => !v.trim() || validCashSessionId(v.trim()),
    ) &&
    (!filters.status || cashStatuses.some((s) => s === filters.status))
  );
}
export function cashPagePath(filters: CashFilters, cursor?: string) {
  if (!validCashFilters(filters) || (cursor !== undefined && (!cursor || cursor.length > 2048)))
    throw new ApiError('INVALID_REQUEST', 'Invalid cash header filters');
  const params = new URLSearchParams({ page_size: '25' });
  for (const key of ['branch_id', 'counter_id', 'cashier_id'] as const) {
    if (filters[key].trim()) params.set(key, filters[key].trim().toLowerCase());
  }
  if (filters.status) params.set('status', filters.status);
  if (cursor) params.set('cursor', cursor);
  return `/api/v1/cash-sessions?${params}`;
}
const invalid = () => new ApiError('INVALID_RESPONSE', 'Cash header response is unavailable');
function visible(row: CashHeader, authority: CashAuthority) {
  return cashOpeningScope(
    { company_id: authority.companyId, branch_id: row.branch_id, counter_id: row.counter_id },
    authority.scopes,
  );
}
export async function readCashPage(
  authority: CashAuthority,
  filters: CashFilters,
  cursor?: string,
) {
  const value = await apiRequest<unknown>(cashPagePath(filters, cursor), {
    accessToken: authority.accessToken,
    companyId: authority.companyId,
  });
  const result = page.safeParse(value);
  if (!result.success) throw invalid();
  const rows = result.data.data;
  if (
    result.data.meta.page_size !== rows.length ||
    new Set(rows.map((r) => r.id)).size !== rows.length ||
    rows.some(
      (row) =>
        !visible(row, authority) ||
        (filters.branch_id.trim() && row.branch_id !== filters.branch_id.trim().toLowerCase()) ||
        (filters.counter_id.trim() && row.counter_id !== filters.counter_id.trim().toLowerCase()) ||
        (filters.cashier_id.trim() && row.cashier_id !== filters.cashier_id.trim().toLowerCase()) ||
        (filters.status && row.status !== filters.status),
    )
  )
    throw invalid();
  return result.data;
}
export async function readCashDetail(authority: CashAuthority, id: string) {
  if (!validCashSessionId(id))
    throw new ApiError('INVALID_REQUEST', 'Invalid cash session identifier');
  const value = await apiRequest<unknown>(`/api/v1/cash-sessions/${encodeURIComponent(id)}`, {
    accessToken: authority.accessToken,
    companyId: authority.companyId,
  });
  const result = detail.safeParse(value);
  if (
    !result.success ||
    result.data.data.id !== id.toLowerCase() ||
    !visible(result.data.data, authority)
  )
    throw invalid();
  return result.data;
}
