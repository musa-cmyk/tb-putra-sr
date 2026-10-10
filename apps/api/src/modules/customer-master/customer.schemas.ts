import { z } from 'zod';

export const normalizedText = (value: string) =>
  value.normalize('NFC').trim().replace(/\s+/gu, ' ');
export const matchText = (value: string | null) =>
  value ? normalizedText(value).normalize('NFKC').toLowerCase() : null;
export const matchPhone = (value: string | null) => (value ? value.replace(/[^0-9+]/g, '') : null);
export const matchTax = (value: string) =>
  value
    .normalize('NFKC')
    .replace(/[\s./-]/gu, '')
    .toUpperCase();
const text = (max: number) => z.string().transform(normalizedText).pipe(z.string().min(1).max(max));
const optionalText = (max: number) => text(max).nullable().optional();
export const customerTypeCreate = z.object({ code: text(32), name: text(96) }).strict();
const version = { expected_version: z.number().int().positive().optional() };
export const customerTypeUpdate = customerTypeCreate
  .partial()
  .extend(version)
  .strict()
  .refine(
    (v) => Object.keys(v).some((k) => k !== 'expected_version'),
    'A mutable field is required',
  );
export const customerCreate = z
  .object({
    customer_no: z.string().trim().min(1).max(48),
    customer_type_id: z.string().uuid(),
    name: text(200),
    alias: optionalText(200),
    phone: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[+0-9().\s-]+$/)
      .refine((v) => /\d/.test(v), 'Invalid phone')
      .nullable()
      .optional(),
    email: z.string().trim().max(160).email().nullable().optional(),
    tax_number: optionalText(64),
    identity_number: optionalText(200),
  })
  .strict();
export const customerUpdate = customerCreate
  .partial()
  .extend(version)
  .strict()
  .refine(
    (v) => Object.keys(v).some((k) => k !== 'expected_version'),
    'A mutable field is required',
  );
export const customerPage = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).optional(),
    search: z.string().trim().max(200).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();
export type CustomerInput = z.infer<typeof customerCreate>;
export type CustomerPatch = z.infer<typeof customerUpdate>;
