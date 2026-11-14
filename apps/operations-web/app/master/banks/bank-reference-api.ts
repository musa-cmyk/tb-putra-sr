import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../lib/api';
export type BankReference = components['schemas']['BankReferenceRecord'];
export type BankScope = { scope_type: string; scope_id: string; effect: string };
type Context = {
  company_id: string;
  branch_id?: string | null;
  warehouse_id?: string | null;
  counter_id?: string | null;
};
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const scopeIdentity = (v: string) =>
  (v.startsWith('{') && v.endsWith('}') ? v.slice(1, -1) : v).replaceAll('-', '').toLowerCase();
// Same canonical path + explicit DENY precedence as the server's F0-A service.
export function bankContextAllowed(scopes: readonly BankScope[], context: Context) {
  if (
    scopes.some(
      (s) =>
        !['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'].includes(s.scope_type) ||
        !['ALLOW', 'DENY'].includes(s.effect) ||
        !/^[a-f0-9]{32}$/.test(scopeIdentity(s.scope_id)),
    )
  )
    return false;
  const path: Record<string, string | undefined | null> = {
    COMPANY: context.company_id,
    BRANCH: context.branch_id,
    WAREHOUSE: context.warehouse_id,
    COUNTER: context.counter_id,
  };
  const matched = scopes.filter(
    (s) => path[s.scope_type] && scopeIdentity(s.scope_id) === scopeIdentity(path[s.scope_type]!),
  );
  return !matched.some((s) => s.effect === 'DENY') && matched.some((s) => s.effect === 'ALLOW');
}
export const bankReferenceSchema: z.ZodType<BankReference> = z
  .object({
    id: uuid,
    company_id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(120),
    branch_id: uuid.nullable(),
    branch_code: z.string().min(1).max(32).nullable(),
    branch_name: z.string().min(1).max(160).nullable(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict()
  .superRefine((v, c) => {
    if (
      (v.branch_id === null) !== (v.branch_code === null) ||
      (v.branch_id === null) !== (v.branch_name === null)
    )
      c.addIssue({ code: 'custom', message: 'Canonical branch reference unavailable' });
  });
export const emptyBankFilters = { search: '', active: '' };
export function bankFilters(d: typeof emptyBankFilters): Record<string, string> | null {
  const search = d.search.trim();
  if (search.length > 160 || (d.active && !['true', 'false'].includes(d.active))) return null;
  return { ...(search ? { search } : {}), ...(d.active ? { active: d.active } : {}) };
}
type Boundary = { accessToken: string; companyId: string; scopes: readonly BankScope[] };
const metadata = z.object({
  data_as_of: z.string().datetime({ offset: true }),
  freshness_status: z.enum(['CURRENT', 'STALE']),
});
const visible = (b: Boundary, row: BankReference) =>
  row.company_id === b.companyId.toLowerCase() &&
  bankContextAllowed(b.scopes, { company_id: b.companyId, branch_id: row.branch_id });
export const validBankId = (value: string) => uuid.safeParse(value).success;
export async function listBankReferences(
  b: Boundary,
  filters: Record<string, string>,
  cursor: string | null,
) {
  const q = z
    .object({
      search: z.string().max(160).optional(),
      active: z.enum(['true', 'false']).optional(),
    })
    .strict()
    .parse(filters);
  if (cursor !== null && (!cursor || cursor.length > 2048))
    throw new ApiError('VALIDATION_FAILED', 'Invalid bank reference cursor');
  const query = new URLSearchParams({
    page_size: '25',
    ...(q.search !== undefined ? { search: q.search } : {}),
    ...(q.active !== undefined ? { active: q.active } : {}),
    ...(cursor ? { cursor } : {}),
  });
  const response = await apiRequest<unknown>(`/api/v1/banks?${query}`, b),
    rows = z.array(bankReferenceSchema).max(25).safeParse(response.data),
    meta = metadata
      .extend({ next_cursor: z.string().min(1).max(2048).nullable() })
      .safeParse(response.meta);
  if (
    !rows.success ||
    !meta.success ||
    rows.data.some(
      (row) => !visible(b, row) || (q.active !== undefined && row.active !== (q.active === 'true')),
    ) ||
    new Set(rows.data.map((v) => v.id)).size !== rows.data.length ||
    (meta.data.next_cursor !== null && (!rows.data.length || meta.data.next_cursor === cursor))
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical bank reference page unavailable',
      response.meta.request_id,
    );
  return {
    items: rows.data,
    next: meta.data.next_cursor,
    dataAsOf: meta.data.data_as_of,
    freshness: meta.data.freshness_status,
  };
}
export async function readBankReference(b: Boundary, id: string) {
  const target = uuid.safeParse(id);
  if (!target.success) throw new ApiError('VALIDATION_FAILED', 'Invalid bank reference link');
  const response = await apiRequest<unknown>(`/api/v1/banks/${target.data}`, b),
    row = bankReferenceSchema.safeParse(response.data),
    meta = metadata.safeParse(response.meta);
  if (!row.success || !meta.success || row.data.id !== target.data || !visible(b, row.data))
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical bank reference detail unavailable',
      response.meta.request_id,
    );
  return { item: row.data, dataAsOf: meta.data.data_as_of, freshness: meta.data.freshness_status };
}
