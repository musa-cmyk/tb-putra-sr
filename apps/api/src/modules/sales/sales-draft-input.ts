import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { manualQuantity } from '../pricing/manual-price.contract.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import { deliveryFee } from './sales-draft-calculation.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const quantity = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/)
  .transform((value) => {
    const [integer, fraction = ''] = value.split('.');
    return manualQuantity.parse(`${integer}.${fraction.padEnd(4, '0')}`);
  });

// CMD-01 syntax only: no tax/rounding/numbering policy, totals, permission or DB writes.
// A valid payload is NOT an authorized/calculated/ready-to-save order.
export const salesDraftCreateSyntax = z
  .object({
    branch_id: uuid,
    counter_id: uuid.nullable().optional(),
    customer_id: uuid.nullable().optional(),
    fulfillment_type: z.enum(['PICKUP', 'DELIVERY']),
    settlement_intent: z.enum(['CASH', 'CREDIT']).optional(),
    // DLV-02: delivery fee entered at sale time (DELIVERY only; default Rp0).
    delivery_fee: deliveryFee.optional(),
    // ZONE-01: delivery zone (DELIVERY only); its fee fills the fee when none is typed.
    delivery_zone_id: uuid.nullable().optional(),
    items: z
      .array(
        z
          .object({
            sku_id: uuid,
            unit_id: uuid,
            qty: quantity,
            price_override: priceMoney.optional(),
          })
          .strict(),
      )
      .min(1),
    // CMD-01 names this array but does not define its caller entry format.
    // Non-empty adjustments remain unavailable; do not invent a configuration shape.
    adjustments: z.array(z.unknown()).optional(),
    client_reference: z.string().nullable().optional(),
  })
  .strict();
export type UntrustedSalesDraftInput = z.infer<typeof salesDraftCreateSyntax>;

export function parsePosDraftCreateInput(
  raw: unknown,
  selectedContext: { branch_id: string; counter_id: string },
): UntrustedSalesDraftInput {
  const input = salesDraftCreateSyntax.parse(raw);
  const branch = uuid.parse(selectedContext.branch_id);
  const counter = uuid.parse(selectedContext.counter_id);
  if (input.branch_id !== branch || (input.counter_id && input.counter_id !== counter))
    throw new AppError(
      403,
      'SCOPE_FORBIDDEN',
      'Cabang atau counter tidak cocok dengan konteks POS.',
    );
  if (!input.counter_id)
    throw AppError.validation('counter_id', 'REQUIRED', 'Counter wajib untuk POS.');
  if (input.items.some((line) => line.price_override !== undefined))
    throw new AppError(409, 'STATE_CONFLICT', 'Binding harga manual Sales belum tersedia.');
  if (input.adjustments?.length)
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'Kontrak perhitungan adjustment Sales belum tersedia.',
    );
  // Fresh identity/permission/DENY, canonical company/master lookup, price/tax totals,
  // numbering, idempotency and atomic save must still run in a future approved writer.
  return input;
}
