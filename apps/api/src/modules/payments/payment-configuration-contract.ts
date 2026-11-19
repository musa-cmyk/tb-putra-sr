import { z } from 'zod';
import { uuid } from './cash-payment-contract.js';
import {
  isSupportedNumberTemplate,
  PROPOSABLE_DOCUMENT_TYPES,
} from '../purchasing/document-number.service.js';
const date = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
const window = { effective_from: date, effective_to: date.nullable() };
export const sequenceConfiguration = z
  .object({
    branch_id: uuid,
    // SETUP-01: absent means PAYMENT_RECEIPT, so receipts proposed before this change keep the
    // exact payload their approval request stored.
    document_type: z.enum(PROPOSABLE_DOCUMENT_TYPES).optional(),
    prefix_template: z.string().min(1).max(64).refine(isSupportedNumberTemplate),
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

/** The document type a numbering proposal configures (absent = PAYMENT_RECEIPT). */
export const proposedDocumentType = (p: { document_type?: string | undefined }) =>
  p.document_type ?? 'PAYMENT_RECEIPT';
