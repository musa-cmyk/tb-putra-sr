// APPROVAL-NAME-01: decides which part of a request's data people read and which part is technical.
// Pure functions; nothing is changed on the server and nothing is dropped, because the page keeps
// the original data in its technical details.

export type Data = Record<string, unknown>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);
export const isData = (value: unknown): value is Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export type NameKind =
  | 'warehouse'
  | 'branch'
  | 'counter'
  | 'item'
  | 'location'
  | 'reason'
  | 'unit'
  | 'priceList'
  | 'paymentMethod'
  | 'supplier';

export const nameKinds: Record<string, NameKind> = {
  warehouse_id: 'warehouse',
  source_warehouse_id: 'warehouse',
  destination_warehouse_id: 'warehouse',
  default_warehouse_id: 'warehouse',
  branch_id: 'branch',
  counter_id: 'counter',
  sku_id: 'item',
  stock_location_id: 'location',
  source_stock_location_id: 'location',
  destination_stock_location_id: 'location',
  reason_code_id: 'reason',
  unit_id: 'unit',
  price_list_id: 'priceList',
  payment_method_id: 'paymentMethod',
  supplier_id: 'supplier',
};

const technicalKeys = new Set([
  'kind',
  'created',
  'line_no',
  'attempt_no',
  'currency_code',
  'period_pattern',
  'calculation_profile',
  'mode',
  'sidik_file',
  'pending_version',
  'order_version',
  'mapping_version',
  'expected_setting_versions',
]);

export function isTechnical(key: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (technicalKeys.has(key) || /(_version|version_no|_hash|_sha256)$/.test(key)) return true;
  return isUuid(value) && !(key in nameKinds);
}

/** Fields people read, in the order the server sent them. */
export function readableEntries(data: Data): Array<[string, unknown]> {
  return Object.entries(data).filter(([key, value]) => !isTechnical(key, value));
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * The request as one list. Many documents describe themselves in the summary and again in the
 * change; a fact is shown once. A current value that differs from the request is kept apart, so a
 * difference is never hidden.
 */
export function splitRequest(input: { summary: Data; change: Data; current: Data }): {
  requested: Data;
  current: Data;
} {
  const requested: Data = { ...input.change };
  // A request for a new reason carries the ID it will get; it names nothing yet.
  const own = 'code' in input.change && 'module' in input.change ? 'reason_code_id' : '';
  if (own) delete requested[own];
  for (const [key, value] of Object.entries(input.summary)) {
    if (key !== 'status' && key !== own && !(key in requested)) requested[key] = value;
  }
  const current = Object.fromEntries(
    Object.entries({ ...input.summary, ...input.current }).filter(
      ([key, value]) => key !== own && !same(requested[key], value),
    ),
  );
  return { requested, current };
}

/**
 * A special sale price arrives as a full calculation record. The approver needs the goods, the
 * prices and the totals; returns null when the data has another shape.
 */
export function priceRequest(change: Data): Data | null {
  const source = isData(change.snapshot) ? change.snapshot : change;
  if (!Array.isArray(source.lines) || !source.lines.length) return null;
  const lines: Data[] = [];
  for (const line of source.lines as unknown[]) {
    if (!isData(line) || !isData(line.current) || !isData(line.original)) return null;
    const net = isData(line.price_net) ? line.price_net : {};
    lines.push({
      sku_id: line.current.sku_id,
      qty: line.current.qty,
      unit_id: line.current.unit_id,
      selling_price: line.original.selling_price,
      minimum_price: line.original.minimum_price,
      proposed_price: line.proposed_price,
      net_amount: net.net_amount,
      below_floor: net.below_floor,
    });
  }
  const totals = isData(source.totals) ? source.totals : {};
  return {
    subtotal: totals.subtotal,
    discount_total: totals.discount_total,
    grand_total: totals.grand_total,
    lines,
  };
}

/** Every ID in the data that has a name somewhere, grouped by what it names. */
export function collectIds(records: Data[]): Record<NameKind, string[]> {
  const found = new Map<NameKind, Set<string>>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (isData(value))
      for (const [key, child] of Object.entries(value)) {
        const kind = nameKinds[key];
        if (kind && isUuid(child)) found.set(kind, (found.get(kind) ?? new Set()).add(child));
        else walk(child);
      }
  };
  records.forEach(walk);
  return Object.fromEntries(
    [...new Set(Object.values(nameKinds))].map((kind) => [kind, [...(found.get(kind) ?? [])]]),
  ) as Record<NameKind, string[]>;
}
