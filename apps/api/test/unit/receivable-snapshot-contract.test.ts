import { describe, expect, it } from 'vitest';
import type { ReceivableLedgerSnapshot } from '../../src/modules/receivables/receivable-ledger-projection.js';
import {
  bindReceivableSnapshotContract,
  type ReceivableCaptureContext,
  type ReceivableCaptureView,
} from '../../src/modules/receivables/receivable-snapshot-contract.js';

const id = (n: number) => `b8000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const context: ReceivableCaptureContext = {
  company_id: id(1),
  customer_id: id(2),
  captured_at: '2026-10-26T00:00:00Z',
};
const invoice = id(3);
function contract(input: ReceivableCaptureContext = context) {
  const bound = bindReceivableSnapshotContract(input);
  if (bound.status !== 'BOUND') throw new Error('Synthetic binding must be valid');
  return bound;
}
function row(n: number, delta: string, invoiceId: string | null = invoice) {
  return {
    id: id(100 + n),
    company_id: context.company_id,
    customer_id: context.customer_id,
    posting_id: id(200 + n),
    sequence_no: 1,
    occurred_at: '2026-10-20T00:00:00Z',
    created_at: '2026-10-21T00:00:00Z',
    created_by: id(9),
    sales_invoice_id: invoiceId,
    payment_allocation_id: null,
    entry_type: 'SYNTHETIC_DELTA',
    amount_delta: delta,
    due_date: null,
    reference_type: 'SYNTHETIC_REFERENCE',
    reference_id: id(300 + n),
  } satisfies ReceivableLedgerSnapshot['entries'][number];
}
// Controls are separate fixture constants, never a reduction of returned rows.
function observation(view: ReceivableCaptureView) {
  return {
    status: 'AVAILABLE' as const,
    rows: {
      view,
      entries: [row(1, '100.00'), row(2, '-25.00'), row(3, '5.00', null)],
    },
    controls: {
      view,
      row_count: 3,
      signed_total: '80.00',
      groups: [
        { sales_invoice_id: invoice as string | null, row_count: 2, signed_total: '75.00' },
        { sales_invoice_id: null as string | null, row_count: 1, signed_total: '5.00' },
      ],
    },
  };
}

describe('BR-03.08 / AC-REC-01-03,05 canonical capture contract (no database)', () => {
  it('reconciles rows against separate count, total and invoice/unassigned controls', () => {
    const bound = contract();
    const result = bound.validate(observation(bound.view));
    expect(result).toMatchObject({
      status: 'RECONCILED',
      basis: 'SERVER_CAPTURE_CONTRACT_ONLY',
      checked_controls: 'COUNT_TOTAL_AND_INVOICE_GROUPS',
      view: { ...context, captured_at: '2026-10-26T00:00:00.000Z' },
      projection: { status: 'KNOWN', balance: '80.00', entry_count: 3 },
    });
    expect(result).not.toHaveProperty('allowed');
    expect(result).not.toHaveProperty('credit_limit');
    expect(result).not.toHaveProperty('database_verified');
  });

  it('only accepts empty zero with the bound view and explicit zero controls', () => {
    const bound = contract();
    expect(
      bound.validate({
        status: 'AVAILABLE',
        rows: { view: bound.view, entries: [] },
        controls: { view: bound.view, row_count: 0, signed_total: '0.00', groups: [] },
      }),
    ).toMatchObject({ status: 'RECONCILED', projection: { balance: '0.00', entry_count: 0 } });
    expect(
      bound.validate({ status: 'AVAILABLE', rows: { view: bound.view, entries: [] } }),
    ).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_OBSERVATION',
    });
  });

  it.each(['UNAVAILABLE', 'INCOMPLETE'] as const)('%s has no partial balance', (status) => {
    expect(contract().validate({ status })).toEqual({
      status: 'UNKNOWN',
      reason: `SOURCE_${status}`,
    });
  });

  it.each([
    undefined,
    null,
    {},
    { source_state: 'COMPLETE', expected_entry_count: 0, entries: [] },
  ])('client markers or missing evidence cannot create authority (%j)', (input) =>
    expect(contract().validate(input)).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_OBSERVATION',
    }),
  );

  it.each(['rows', 'controls'] as const)('rejects a serialized/copied %s view', (field) => {
    const bound = contract(),
      input = observation(bound.view);
    input[field].view = { ...bound.view };
    expect(bound.validate(input)).toEqual({ status: 'UNKNOWN', reason: 'CAPTURE_VIEW_MISMATCH' });
  });

  it('does not mix captures even if company, customer and capture time match', () => {
    const first = contract(),
      second = contract(),
      input = observation(first.view);
    input.controls.view = second.view;
    expect(first.validate(input)).toEqual({ status: 'UNKNOWN', reason: 'CAPTURE_VIEW_MISMATCH' });
  });

  it('does not accept a whole JSON round-trip as an internal capture', () => {
    const bound = contract();
    expect(bound.validate(JSON.parse(JSON.stringify(observation(bound.view))))).toEqual({
      status: 'UNKNOWN',
      reason: 'CAPTURE_VIEW_MISMATCH',
    });
  });

  it('copies/freezes the server context and normalizes scope/time without mutating it', () => {
    const source = {
      ...context,
      company_id: context.company_id.toUpperCase(),
      captured_at: '2026-10-26T07:00:00+07:00',
    };
    const bound = contract(source);
    source.customer_id = id(99);
    expect(Object.isFrozen(bound)).toBe(true);
    expect(Object.isFrozen(bound.view)).toBe(true);
    expect(bound.view).toEqual({ ...context, captured_at: '2026-10-26T00:00:00.000Z' });
    expect(bound.validate(observation(bound.view))).toHaveProperty('status', 'RECONCILED');
  });

  it('invalid server capture context fails closed', () => {
    expect(bindReceivableSnapshotContract({ ...context, captured_at: 'yesterday' })).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_CAPTURE_CONTEXT',
    });
  });

  it.each(['company_id', 'customer_id'] as const)(
    'row %s must match the server binding',
    (field) => {
      const bound = contract(),
        input = observation(bound.view);
      input.rows.entries[0]![field] = id(99);
      expect(bound.validate(input)).toEqual({
        status: 'UNKNOWN',
        reason: 'ROW_PROJECTION_UNKNOWN',
        detail: 'SCOPE_MISMATCH',
      });
    },
  );

  it('preserves a safe projection failure code when a row postdates capture', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries[0]!.created_at = '2026-10-27T00:00:00Z';
    expect(bound.validate(input)).toEqual({
      status: 'UNKNOWN',
      reason: 'ROW_PROJECTION_UNKNOWN',
      detail: 'SNAPSHOT_TIME_MISMATCH',
    });
  });

  it('detects truncated rows using the independent count, never inventing an empty balance', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries = [];
    expect(bound.validate(input)).toEqual({
      status: 'UNKNOWN',
      reason: 'ROW_PROJECTION_UNKNOWN',
      detail: 'COUNT_MISMATCH',
    });
  });

  it('rejects the same count with a different signed total', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.controls.signed_total = '80.01';
    expect(bound.validate(input)).toEqual({
      status: 'UNKNOWN',
      reason: 'CONTROL_RECONCILIATION_MISMATCH',
    });
  });

  it('detects invoice reattribution even when total and count still match', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries[0]!.sales_invoice_id = id(4);
    expect(bound.validate(input)).toEqual({
      status: 'UNKNOWN',
      reason: 'CONTROL_RECONCILIATION_MISMATCH',
    });
  });

  it.each(['missing', 'duplicate', 'count', 'amount', 'scope'] as const)(
    'rejects %s group controls without dropping the unassigned group',
    (defect) => {
      const bound = contract(),
        input = observation(bound.view);
      if (defect === 'missing') input.controls.groups.pop();
      if (defect === 'duplicate') input.controls.groups[1] = { ...input.controls.groups[0]! };
      if (defect === 'count') input.controls.groups[0]!.row_count = 1;
      if (defect === 'amount') input.controls.groups[0]!.signed_total = '74.00';
      if (defect === 'scope') input.controls.groups[0]!.sales_invoice_id = id(99);
      expect(bound.validate(input)).toEqual({
        status: 'UNKNOWN',
        reason: 'CONTROL_RECONCILIATION_MISMATCH',
      });
    },
  );

  it.each(['NaN', '8e1', '-0.00', '080.00', '80.001'])(
    'rejects malformed aggregate %s rather than rounding/coercing',
    (total) => {
      const bound = contract(),
        input = observation(bound.view);
      input.controls.signed_total = total;
      expect(bound.validate(input)).toEqual({ status: 'UNKNOWN', reason: 'INVALID_OBSERVATION' });
    },
  );

  it('preserves exact aggregates beyond single-row precision', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries = [row(1, '99999999999999999.99'), row(2, '0.01')];
    input.controls.row_count = 2;
    input.controls.signed_total = '100000000000000000.00';
    input.controls.groups = [
      { sales_invoice_id: invoice, row_count: 2, signed_total: input.controls.signed_total },
    ];
    expect(bound.validate(input)).toMatchObject({
      status: 'RECONCILED',
      projection: { balance: input.controls.signed_total },
    });
  });

  it('retains a zero group with offsetting rows and accepts control/row permutations', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries[1]!.amount_delta = '-100.00';
    input.controls.signed_total = '5.00';
    input.controls.groups[0]!.signed_total = '0.00';
    const before = bound.validate(input);
    input.rows.entries.reverse();
    input.controls.groups.reverse();
    expect(bound.validate(input)).toEqual(before);
    expect(before).toMatchObject({
      status: 'RECONCILED',
      projection: { invoices: [{ balance: '0.00', entry_count: 2 }] },
    });
  });

  it('validation leaves frozen observations intact and exposes no raw rows or error payload', () => {
    const bound = contract(),
      input = observation(bound.view);
    input.rows.entries.forEach(Object.freeze);
    input.controls.groups.forEach(Object.freeze);
    Object.freeze(input.rows.entries);
    Object.freeze(input.controls.groups);
    Object.freeze(input.rows);
    Object.freeze(input.controls);
    Object.freeze(input);
    expect(bound.validate(input)).toHaveProperty('status', 'RECONCILED');
    expect(bound.validate({ ...input, expected_entry_count: 3, credit_limit: '1000.00' })).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_OBSERVATION',
    });
  });
});
