export interface SalesFilters {
  search: string;
  status: string;
  branch_id: string;
  customer_id: string;
  from: string;
  to: string;
}
export const emptySalesFilters: SalesFilters = {
  search: '',
  status: '',
  branch_id: '',
  customer_id: '',
  from: '',
  to: '',
};
export class SalesDateError extends Error {
  constructor(readonly code: 'INVALID_DATE' | 'INVALID_RANGE') {
    super(code);
  }
}
// UTC diberi label eksplisit; tidak menebak business day usaha.
function utc(value: string): string | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new SalesDateError('INVALID_DATE');
  const date = new Date(value + ':00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== value)
    throw new SalesDateError('INVALID_DATE');
  return date.toISOString();
}
export function salesFilterParams(filters: SalesFilters, cursor: string | null) {
  const from = utc(filters.from),
    to = utc(filters.to);
  if (from && to && from > to) throw new SalesDateError('INVALID_RANGE');
  const params = new URLSearchParams({ page_size: '25' });
  if (filters.search.trim()) params.set('search', filters.search.trim());
  for (const key of ['status', 'branch_id', 'customer_id'] as const)
    if (filters[key]) params.set(key, filters[key]);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (cursor) params.set('cursor', cursor);
  return params;
}
