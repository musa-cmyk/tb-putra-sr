import { describe, expect, it } from 'vitest';
import {
  reconstructReceivableLedger,
  type ReceivableLedgerSnapshot,
} from '../../src/modules/receivables/receivable-ledger-projection.js';

const id = (value: number) => `a9000000-0000-4000-8000-${value.toString().padStart(12, '0')}`;
const company = id(1),
  customer = id(2),
  invoiceA = id(3),
  invoiceB = id(4);
type Entry = ReceivableLedgerSnapshot['entries'][number];
function entry(n: number, delta: string, invoice: string | null = invoiceA): Entry {
  return {
    id: id(100 + n),
    company_id: company,
    customer_id: customer,
    posting_id: id(200 + n),
    sequence_no: 1,
    occurred_at: '2026-10-20T00:00:00Z',
    created_at: '2026-10-21T00:00:00Z',
    created_by: id(9),
    sales_invoice_id: invoice,
    payment_allocation_id: null,
    entry_type: 'SYNTHETIC_DELTA',
    amount_delta: delta,
    due_date: '2026-11-20',
    reference_type: 'SYNTHETIC_REFERENCE',
    reference_id: id(300 + n),
  };
}
function snapshot(entries: Entry[]): ReceivableLedgerSnapshot {
  return {
    source_state: 'COMPLETE',
    company_id: company,
    customer_id: customer,
    as_of: '2026-10-26T00:00:00Z',
    expected_entry_count: entries.length,
    entries,
  };
}
function known(input: unknown) {
  const result = reconstructReceivableLedger(input);
  if (result.status !== 'KNOWN') throw new Error(`Expected known projection, got ${result.reason}`);
  return result;
}
function unknown(input: unknown, reason: string) {
  expect(reconstructReceivableLedger(input)).toEqual({ status: 'UNKNOWN', reason });
}

describe('BR-03.08 / BR-05.12 / AC-REC-01-03 exact ledger projection only', () => {
  it('complete empty snapshot is known zero, without a credit decision', () => {
    const result = known(snapshot([]));
    expect(result.balance).toBe('0.00');
    expect(result.invoices).toEqual([]);
    expect(result.unassigned).toEqual({ balance: '0.00', entry_count: 0 });
    expect(result.reconciliation).toEqual({
      ledger_total: '0.00',
      invoice_total: '0.00',
      unassigned_total: '0.00',
      difference: '0.00',
      balanced: true,
      grouped_entry_count: 0,
    });
    expect(result).not.toHaveProperty('credit_limit');
    expect(result).not.toHaveProperty('allowed');
  });

  it('reconstructs invoice, partial settlement and unassigned signed balances', () => {
    const result = known(
      snapshot([
        entry(1, '100.00'),
        entry(2, '-25.00'),
        entry(3, '40.00', invoiceB),
        entry(4, '10.00', null),
        entry(5, '-5.00', null),
      ]),
    );
    expect(result.balance).toBe('120.00');
    expect(result.invoices).toEqual([
      { sales_invoice_id: invoiceA, balance: '75.00', entry_count: 2 },
      { sales_invoice_id: invoiceB, balance: '40.00', entry_count: 1 },
    ]);
    expect(result.unassigned).toEqual({ balance: '5.00', entry_count: 2 });
    expect(result.reconciliation).toEqual({
      ledger_total: '120.00',
      invoice_total: '115.00',
      unassigned_total: '5.00',
      difference: '0.00',
      balanced: true,
      grouped_entry_count: 5,
    });
  });

  it('preserves a negative credit balance instead of clamping it', () => {
    expect(known(snapshot([entry(1, '-12.34')])).balance).toBe('-12.34');
  });

  it('offsetting correction rows remain in the count and net to zero', () => {
    const a = entry(1, '100.00'),
      b = entry(2, '-100.00');
    a.payment_allocation_id = b.payment_allocation_id = id(8);
    const result = known(snapshot([a, b]));
    expect(result.balance).toBe('0.00');
    expect(result.invoices[0]).toEqual({
      sales_invoice_id: invoiceA,
      balance: '0.00',
      entry_count: 2,
    });
  });

  it('opaque reversal labels never invent an inverse sign or reversal link', () => {
    const row = { ...entry(1, '10.00'), entry_type: 'REVERSAL', reference_type: 'REVERSAL' };
    expect(known(snapshot([row])).balance).toBe('10.00');
  });

  it('retains cents beyond Number precision and row precision in aggregate', () => {
    expect(known(snapshot([entry(1, '99999999999999999.99'), entry(2, '0.01')])).balance).toBe(
      '100000000000000000.00',
    );
  });

  it('does not reject a temporary large subtotal that later offsets', () => {
    const rows = [
      entry(1, '99999999999999999.99'),
      entry(2, '99999999999999999.99'),
      entry(3, '-99999999999999999.99'),
    ];
    expect(known(snapshot(rows)).balance).toBe('99999999999999999.99');
    expect(known(snapshot([...rows].reverse()))).toEqual(known(snapshot(rows)));
  });

  it('is deterministic and leaves the frozen input unchanged', () => {
    const rows = [entry(1, '0.10', invoiceB), entry(2, '0.20', invoiceA)];
    const input = snapshot(rows),
      before = structuredClone(input);
    rows.forEach(Object.freeze);
    Object.freeze(rows);
    Object.freeze(input);
    const result = known(input);
    expect(result.balance).toBe('0.30');
    expect(input).toEqual(before);
    expect(known(snapshot([...rows].reverse()))).toEqual(result);
  });

  it.each(['UNAVAILABLE', 'INCOMPLETE'])(
    '%s never supplies a balance even if some rows are present',
    (state) =>
      unknown(
        { ...snapshot([entry(1, '1.00')]), source_state: state },
        state === 'UNAVAILABLE' ? 'SOURCE_UNAVAILABLE' : 'SOURCE_INCOMPLETE',
      ),
  );
  it.each([undefined, null, {}, { entries: [] }])('missing source is not zero (%j)', (input) =>
    unknown(input, 'INVALID_SNAPSHOT'),
  );
  it('rejects count mismatch without returning a partial total', () =>
    unknown({ ...snapshot([entry(1, '1.00')]), expected_entry_count: 2 }, 'COUNT_MISMATCH'));
  it.each(['company_id', 'customer_id'] as const)('rejects foreign %s', (field) =>
    unknown(
      snapshot([entry(1, '1.00'), { ...entry(2, '2.00'), [field]: id(99) }]),
      'SCOPE_MISMATCH',
    ),
  );
  it('rejects duplicate row ID even with a different posting position', () => {
    const a = entry(1, '1.00'),
      b = { ...entry(2, '2.00'), id: a.id.toUpperCase() };
    unknown(snapshot([a, b]), 'DUPLICATE_ENTRY');
  });
  it('rejects duplicate posting/sequence even with different row IDs', () => {
    const a = entry(1, '1.00'),
      b = { ...entry(2, '2.00'), posting_id: a.posting_id.toUpperCase() };
    unknown(snapshot([a, b]), 'DUPLICATE_ENTRY');
  });
  it.each(['0.00', '-0.00'])('rejects zero delta %s as required by migration 55', (delta) =>
    unknown(snapshot([entry(1, delta)]), 'ZERO_DELTA'),
  );
  it.each(['NaN', '1e3', '1.001', '100000000000000000.00', ' 1.00', '01.00'])(
    'rejects non-canonical numeric(19,2) input %s',
    (delta) => unknown(snapshot([entry(1, delta)]), 'INVALID_SNAPSHOT'),
  );
  it('does not accept a JavaScript number as money', () =>
    unknown(
      {
        ...snapshot([]),
        expected_entry_count: 1,
        entries: [{ ...entry(1, '1.00'), amount_delta: 1 }],
      },
      'INVALID_SNAPSHOT',
    ));
  it('requires nullable fields explicitly; missing invoice does not become unassigned', () => {
    const partial: Partial<Entry> = { ...entry(1, '1.00') };
    delete partial.sales_invoice_id;
    unknown({ ...snapshot([]), expected_entry_count: 1, entries: [partial] }, 'INVALID_SNAPSHOT');
  });
  it('rejects malformed metadata/date without selecting business enums', () =>
    unknown(
      snapshot([{ ...entry(1, '1.00'), due_date: '2026-02-30', entry_type: '' }]),
      'INVALID_SNAPSHOT',
    ));
  it('rejects a row created after snapshot capture', () =>
    unknown(
      snapshot([{ ...entry(1, '1.00'), created_at: '2026-10-27T00:00:00Z' }]),
      'SNAPSHOT_TIME_MISMATCH',
    ));
  it('normalizes timestamp offsets and does not invent a business-date filter', () => {
    const input = snapshot([{ ...entry(1, '1.00'), occurred_at: '2026-12-01T00:00:00Z' }]);
    input.as_of = '2026-10-26T07:00:00+07:00';
    const result = known(input);
    expect(result.as_of).toBe('2026-10-26T00:00:00.000Z');
    expect(result.balance).toBe('1.00');
  });
  it('does not accept policy/limit values in the snapshot contract', () =>
    unknown({ ...snapshot([]), credit_limit: '999999.00' }, 'INVALID_SNAPSHOT'));
});
