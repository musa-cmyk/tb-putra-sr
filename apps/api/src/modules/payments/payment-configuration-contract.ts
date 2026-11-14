import { z } from 'zod';
import { uuid } from './cash-payment-contract.js';
const date = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
const window = { effective_from: date, effective_to: date.nullable() };
export const sequenceConfiguration = z
  .object({
    branch_id: uuid,
    prefix_template: z
      .string()
      .min(1)
      .max(64)
      // eslint-disable-next-line no-control-regex -- deliberately rejects control characters
      .refine((v) => v.includes('{SEQ}') && !/[\u0000-\u001f\u007f]/u.test(v)),
    period_pattern: z.enum(['NONE', 'YYYY', 'YYYYMM']),
    ...window,
  })
  .strict();
export const cashContextConfiguration = z
  .object({ counter_id: uuid, expected_method_version: z.number().int().positive(), ...window })
  .strict();
export const configProposalSchema = z.discriminatedUnion('kind', [
  sequenceConfiguration.extend({ kind: z.literal('RECEIPT_SEQUENCE'), configuration_id: uuid }),
  cashContextConfiguration.extend({
    kind: z.literal('METHOD_CONTEXT'),
    configuration_id: uuid,
    branch_id: uuid,
    payment_method_id: uuid,
  }),
]);
export type ConfigurationKind = 'METHOD_CONTEXT' | 'RECEIPT_SEQUENCE';
export const configurationCode = (kind: ConfigurationKind) =>
  kind === 'METHOD_CONTEXT'
    ? {
        subject: 'master.payment_cash_context',
        module: 'master.payment_method',
        action: 'master.payment_method.update',
      }
    : {
        subject: 'admin.payment_receipt_sequence',
        module: 'admin.document_sequence',
        action: 'admin.document_sequence.create',
      };
export const configurationQueued = z
  .object({
    configuration_id: uuid,
    approval_request_id: uuid,
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
  })
  .strict();
