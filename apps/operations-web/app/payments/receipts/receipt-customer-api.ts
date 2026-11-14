import { z } from 'zod';
import { apiRequest, ApiError } from '../../lib/api';
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const header = z.object({
  id: uuid,
  company_id: uuid,
  customer_no: z.string().min(1).max(48),
  name: z.string().min(1).max(200),
  active: z.boolean(),
  version_no: z.number().int().positive(),
});
export type ReceiptCustomer = Pick<
  z.output<typeof header>,
  'id' | 'customer_no' | 'name' | 'active'
>;
type Scope = { scope_type: string; scope_id: string; effect: 'ALLOW' | 'DENY' };
const identity = (value: string) => {
  const v = value.replace(/^\{|\}$/g, '').replaceAll('-', '');
  return /^[a-f0-9]{32}$/i.test(v) ? v.toLowerCase() : value;
};
export function customerLookupScope(
  context: {
    company_id: string;
    branch_id: string | null;
    warehouse_id: string | null;
    counter_id: string | null;
  },
  scopes: readonly Scope[],
) {
  const company = scopes.filter(
    (s) => s.scope_type === 'COMPANY' && identity(s.scope_id) === identity(context.company_id),
  );
  const path = [
    ['COMPANY', context.company_id],
    ['BRANCH', context.branch_id],
    ['WAREHOUSE', context.warehouse_id],
    ['COUNTER', context.counter_id],
  ];
  return (
    company.some((s) => s.effect === 'ALLOW') &&
    !scopes.some(
      (s) =>
        s.effect === 'DENY' &&
        path.some(
          ([type, id]) => id && s.scope_type === type && identity(s.scope_id) === identity(id),
        ),
    )
  );
}
export function customerSearch(raw: string) {
  const normalized = raw.normalize('NFC').trim();
  return normalized.length <= 200 ? normalized : null;
}
export async function listReceiptCustomers(
  boundary: { accessToken: string; companyId: string },
  search: string,
  cursor: string | null,
) {
  const normalized = customerSearch(search);
  if (normalized === null || (cursor !== null && (!cursor || cursor.length > 2048)))
    throw new ApiError('VALIDATION_FAILED', 'Customer search unavailable');
  const query = new URLSearchParams({
    page_size: '25',
    search: normalized,
    ...(cursor ? { cursor } : {}),
  });
  // Existing audited Customer Master read, not a new permission-free payment lookup.
  // No active=true restriction: historical receipts may belong to inactive customers.
  const result = await apiRequest<unknown>(`/api/v1/customers?${query}`, boundary);
  const data = z.array(header).max(25).safeParse(result.data),
    meta = z.object({ next_cursor: z.string().min(1).max(2048).nullable() }).safeParse(result.meta);
  if (
    !data.success ||
    !meta.success ||
    data.data.some((v) => v.company_id !== boundary.companyId.toLowerCase()) ||
    new Set(data.data.map((v) => v.id)).size !== data.data.length ||
    (meta.data.next_cursor !== null && (!data.data.length || meta.data.next_cursor === cursor))
  )
    throw new ApiError('INVALID_RESPONSE', 'Customer search unavailable', result.meta.request_id);
  // Deliberately discard contacts, masked identifiers, tax/profile fields and versions.
  return {
    items: data.data.map(({ id, customer_no, name, active }) => ({
      id,
      customer_no,
      name,
      active,
    })),
    next: meta.data.next_cursor,
  };
}
