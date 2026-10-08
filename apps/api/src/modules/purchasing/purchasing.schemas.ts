import { z } from 'zod';
const id = z.string().uuid();
const text = z.string().trim().min(1).max(240);
const qty = z.string().regex(/^\d{1,15}(?:\.\d{1,4})?$/u);
const money = z.string().regex(/^\d{1,17}(?:\.\d{1,2})?$/u);
const date = z.string().date();
export const supplierSchema = z
  .object({
    supplier_no: text.max(48),
    name: text.max(200),
    phone: z.string().max(32).nullable(),
    email: z.string().email().max(160).nullable(),
    tax_number: z.string().max(64).nullable(),
    address_json: z.record(z.string(), z.unknown()),
    default_payment_term_days: z.number().int().nonnegative(),
  })
  .strict();
export const contactSchema = z
  .object({
    name: text.max(160),
    role_title: z.string().max(96).nullable(),
    phone: z.string().max(32).nullable(),
    email: z.string().email().max(160).nullable(),
    is_primary: z.boolean(),
  })
  .strict();
export const supplierUpdateSchema = supplierSchema.extend({
  tax_number: supplierSchema.shape.tax_number.optional(),
  expected_version: z.number().int().positive().optional(),
});
export const orderSchema = z
  .object({
    warehouse_id: id,
    supplier_id: id,
    order_date: date,
    expected_date: date.nullable(),
    currency_code: z.string().regex(/^[A-Z]{3}$/u),
    payment_term_days: z.number().int().nonnegative(),
    notes: z.string().max(4000).nullable(),
    lines: z
      .array(
        z
          .object({
            sku_id: id,
            sku_unit_id: id,
            qty,
            unit_price: money,
            discount_amount: money,
            tax_amount: money,
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export const receiptSchema = z
  .object({
    warehouse_id: id,
    supplier_id: id,
    purchase_order_id: id.nullable(),
    received_at: z.string().datetime({ offset: true }),
    supplier_document_no: text.max(96),
    reason_code_id: id.nullable(),
    reference: text.nullable(),
    notes: z.string().max(4000).nullable(),
    lines: z
      .array(
        z
          .object({
            purchase_order_item_id: id.nullable(),
            sku_id: id,
            sku_unit_id: id,
            received_qty: qty,
            accepted_qty_base: qty,
            rejected_qty_base: qty,
            stock_location_id: id,
            condition: z.enum(['GOOD', 'DAMAGED']),
            unit_cost: z.string().regex(/^\d{1,13}(?:\.\d{1,6})?$/u),
            batch_no: z.string().max(64).nullable(),
            expiry_date: date.nullable(),
            reason_code_id: id.nullable(),
            evidence_reference: text.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export const reversalSchema = z
  .object({
    reason_code_id: id,
    reason: text,
    lines: z
      .array(z.object({ goods_receipt_item_id: id, quantity_base: qty }).strict())
      .min(1)
      .max(200),
  })
  .strict();
export const versionSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();
export const reasonSchema = versionSchema.extend({ reason: text }).strict();
export const sentSchema = versionSchema
  .extend({ reference: text.nullable(), note: z.string().max(4000).nullable() })
  .strict();
export const invoiceSchema = z
  .object({
    supplier_id: id,
    purchase_order_id: id.nullable(),
    branch_id: id,
    supplier_invoice_no: text.max(96),
    invoice_date: date,
    due_date: date,
    lines: z
      .array(
        z
          .object({
            goods_receipt_item_id: id,
            qty_base: qty,
            unit_price: money,
            tax_amount: money,
            description: text,
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export type OrderInput = z.infer<typeof orderSchema>;
export type ReceiptInput = z.infer<typeof receiptSchema>;
export type ReversalInput = z.infer<typeof reversalSchema>;
