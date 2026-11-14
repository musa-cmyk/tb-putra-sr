import { z } from 'zod';
const text = (max: number) => z.string().trim().min(1).max(max);
const date = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
// No conversion through Number/parseFloat. PostgreSQL receives exact decimal strings.
export const priceMoney = z.string().regex(/^(?:0|[1-9]\d{0,16})\.\d{2}$/);
const dates = { effective_from: date, effective_to: date.nullable() };
const ordered = (v: { effective_from: string; effective_to: string | null }) =>
  v.effective_to === null || v.effective_to > v.effective_from;
export const priceListFields = z
  .object({
    code: text(48).transform((v) => v.toUpperCase()),
    name: text(120),
    customer_type_id: z.string().uuid().nullable(),
    customer_id: z.string().uuid().nullable().default(null),
    contract_reference: text(120).nullable().default(null),
    branch_id: z.string().uuid().nullable(),
    ...dates,
    priority: z.number().int().min(-2147483648).max(2147483647),
  })
  .strict();
export const priceListCreate = priceListFields
  .refine(ordered, 'Invalid effective interval')
  .refine(
    (v) =>
      (v.customer_id === null) === (v.contract_reference === null) &&
      !(v.customer_id && v.customer_type_id),
    'Contract customer/reference must be paired and cannot target a segment',
  );
export const priceListPatch = priceListFields
  .partial()
  .extend({
    customer_id: z.string().uuid().nullable().optional(),
    contract_reference: text(120).nullable().optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (v) => Object.keys(v).some((k) => k !== 'expected_version'),
    'A mutable field is required',
  );
export const priceItemFields = z
  .object({
    sku_id: z.string().uuid(),
    unit_id: z.string().uuid(),
    selling_price: priceMoney,
    minimum_price: priceMoney,
    supersedes_price_item_id: z.string().uuid().nullable().default(null),
    supersedes_price_item_version_no: z.number().int().positive().nullable().default(null),
    ...dates,
  })
  .strict();
export const priceItemCreate = priceItemFields
  .refine(ordered, 'Invalid effective interval')
  .refine(
    (v) => (v.supersedes_price_item_id === null) === (v.supersedes_price_item_version_no === null),
    'Predecessor identity and version must be paired',
  );
export const priceItemPatch = priceItemFields
  .omit({
    sku_id: true,
    unit_id: true,
    supersedes_price_item_id: true,
    supersedes_price_item_version_no: true,
  })
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine(
    (v) => Object.keys(v).some((k) => k !== 'expected_version'),
    'A mutable field is required',
  );
export const pricePage = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().max(2000).optional(),
    branch_id: z.string().uuid().optional(),
    customer_id: z.string().uuid().optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();
