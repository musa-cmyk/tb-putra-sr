import { z } from 'zod';
import {
  reconstructReceivableLedger,
  type ReceivableLedgerProjection,
  type ReceivableLedgerSnapshot,
  type ReceivableProjectionUnknownReason,
} from './receivable-ledger-projection.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const timestamp = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
// SUM(numeric(19,2)) for at most MAX_SAFE_INTEGER rows can exceed row precision.
const aggregate = z
  .string()
  .regex(/^-?(?:0|[1-9]\d{0,32})\.\d{2}$/)
  .refine((value) => value !== '-0.00');
const contextSchema = z
  .object({ company_id: uuid, customer_id: uuid, captured_at: timestamp })
  .strict();
const availableSchema = z
  .object({
    status: z.literal('AVAILABLE'),
    rows: z.object({ view: z.unknown(), entries: z.unknown() }).strict(),
    controls: z
      .object({
        view: z.unknown(),
        row_count: count,
        signed_total: aggregate,
        groups: z.array(
          z
            .object({
              sales_invoice_id: uuid.nullable(),
              row_count: count.refine((value) => value > 0),
              signed_total: aggregate,
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();
const missingSchema = z.object({ status: z.enum(['UNAVAILABLE', 'INCOMPLETE']) }).strict();

/**
 * A per-capture object identity owned by server composition, never an HTTP DTO.
 * The future reader must bind both reads to one consistent database view and
 * derive captured_at on the server. Equality of this handle alone cannot prove it.
 */
export type ReceivableCaptureView = Readonly<z.output<typeof contextSchema>>;
export type ReceivableCaptureContext = z.input<typeof contextSchema>;
export type ReceivableCaptureObservation =
  | Readonly<{ status: 'UNAVAILABLE' | 'INCOMPLETE' }>
  | Readonly<{
      status: 'AVAILABLE';
      rows: Readonly<{
        view: ReceivableCaptureView;
        entries: ReceivableLedgerSnapshot['entries'];
      }>;
      controls: Readonly<{
        view: ReceivableCaptureView;
        row_count: number;
        signed_total: string;
        groups: readonly Readonly<{
          sales_invoice_id: string | null;
          row_count: number;
          signed_total: string;
        }>[];
      }>;
    }>;

type UnknownCapture = Readonly<{
  status: 'UNKNOWN';
  reason:
    | 'INVALID_CAPTURE_CONTEXT'
    | 'SOURCE_UNAVAILABLE'
    | 'SOURCE_INCOMPLETE'
    | 'INVALID_OBSERVATION'
    | 'CAPTURE_VIEW_MISMATCH'
    | 'ROW_PROJECTION_UNKNOWN'
    | 'CONTROL_RECONCILIATION_MISMATCH';
  detail?: ReceivableProjectionUnknownReason;
}>;
export type ReceivableCaptureValidation =
  | UnknownCapture
  | Readonly<{
      status: 'RECONCILED';
      basis: 'SERVER_CAPTURE_CONTRACT_ONLY';
      checked_controls: 'COUNT_TOTAL_AND_INVOICE_GROUPS';
      view: ReceivableCaptureView;
      projection: Extract<ReceivableLedgerProjection, { status: 'KNOWN' }>;
    }>;
export type ReceivableSnapshotContract = Readonly<{
  status: 'BOUND';
  view: ReceivableCaptureView;
  validate: (observation: unknown) => ReceivableCaptureValidation;
}>;

const unknown = (
  reason: UnknownCapture['reason'],
  detail?: ReceivableProjectionUnknownReason,
): UnknownCapture =>
  detail ? { status: 'UNKNOWN', reason, detail } : { status: 'UNKNOWN', reason };

/**
 * BR-03.08 / AC-REC-01-03,05: inactive, in-memory validation boundary only.
 * Call from trusted server composition AFTER authorization; never bind this
 * context from a request body. No read, transaction, auth, policy or clock runs.
 *
 * Reader obligations (not implemented/proven here): all canonical customer rows,
 * no hidden pagination/filtering, independent aggregate controls over that same
 * scope, one consistent database snapshot and server capture time. Controls must
 * not be computed by reducing the returned rows or reading exposure_cache.
 */
export function bindReceivableSnapshotContract(
  serverContext: ReceivableCaptureContext,
): ReceivableSnapshotContract | UnknownCapture {
  const context = contextSchema.safeParse(serverContext);
  if (!context.success) return unknown('INVALID_CAPTURE_CONTEXT');
  const view: ReceivableCaptureView = Object.freeze({ ...context.data });
  return Object.freeze({
    status: 'BOUND' as const,
    view,
    validate(observation: unknown): ReceivableCaptureValidation {
      const missing = missingSchema.safeParse(observation);
      if (missing.success)
        return unknown(
          missing.data.status === 'UNAVAILABLE' ? 'SOURCE_UNAVAILABLE' : 'SOURCE_INCOMPLETE',
        );
      const parsed = availableSchema.safeParse(observation);
      if (!parsed.success) return unknown('INVALID_OBSERVATION');
      const { rows, controls } = parsed.data;
      // A JSON round-trip, another capture, or a matching timestamp is not this view.
      if (rows.view !== view || controls.view !== view) return unknown('CAPTURE_VIEW_MISMATCH');
      const projection = reconstructReceivableLedger({
        source_state: 'COMPLETE',
        company_id: view.company_id,
        customer_id: view.customer_id,
        as_of: view.captured_at,
        expected_entry_count: controls.row_count,
        entries: rows.entries,
      });
      if (projection.status === 'UNKNOWN')
        return unknown('ROW_PROJECTION_UNKNOWN', projection.reason);
      if (controls.signed_total !== projection.balance)
        return unknown('CONTROL_RECONCILIATION_MISMATCH');

      const expected = new Map<string | null, { row_count: number; signed_total: string }>(
        projection.invoices.map((invoice) => [
          invoice.sales_invoice_id,
          { row_count: invoice.entry_count, signed_total: invoice.balance },
        ]),
      );
      if (projection.unassigned.entry_count > 0)
        expected.set(null, {
          row_count: projection.unassigned.entry_count,
          signed_total: projection.unassigned.balance,
        });
      if (expected.size !== controls.groups.length)
        return unknown('CONTROL_RECONCILIATION_MISMATCH');
      for (const group of controls.groups) {
        const match = expected.get(group.sales_invoice_id);
        if (
          !match ||
          match.row_count !== group.row_count ||
          match.signed_total !== group.signed_total
        )
          return unknown('CONTROL_RECONCILIATION_MISMATCH');
        expected.delete(group.sales_invoice_id);
      }
      return {
        status: 'RECONCILED',
        basis: 'SERVER_CAPTURE_CONTRACT_ONLY',
        checked_controls: 'COUNT_TOTAL_AND_INVOICE_GROUPS',
        view,
        projection,
      };
    },
  });
}
