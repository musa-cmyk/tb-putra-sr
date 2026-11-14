import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reconcilePaymentAllocationTotals } from '../../src/modules/payments/payment-allocation-totals.js';
import { reconstructReceivableLedger } from '../../src/modules/receivables/receivable-ledger-projection.js';

const id = (n: number) => `cf000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (n: number, amount: string) => ({
  id: id(n),
  company_id: id(1),
  payment_receipt_id: id(2),
  line_no: n,
  amount,
});
const alloc = (
  n: number,
  lineId: string,
  amount: string,
  invoice: string | null = id(20),
  deposit: string | null = null,
) => ({
  id: id(n),
  company_id: id(1),
  payment_line_id: lineId,
  sales_invoice_id: invoice,
  customer_deposit_ledger_id: deposit,
  amount,
});
const snapshot = () => ({
  company_id: id(1),
  receipt_id: id(2),
  total_amount: '0.30',
  lines: [line(3, '0.10'), line(4, '0.20')],
  allocations: [alloc(5, id(3), '0.10'), alloc(6, id(4), '0.15')],
});
describe('BR05 / CMD04 canonical allocation foundation, source only', () => {
  it('reuses existing AR projection for the new canonical column shape (synthetic server snapshot only)', () => {
    const row = {
      id: id(40),
      company_id: id(1),
      customer_id: id(41),
      posting_id: id(42),
      sequence_no: 1,
      occurred_at: '2026-11-05T00:00:00Z',
      created_at: '2026-11-05T00:00:00Z',
      created_by: id(43),
      sales_invoice_id: id(20),
      payment_allocation_id: null,
      entry_type: 'SYNTHETIC_ENTRY',
      amount_delta: '0.30',
      due_date: '2026-11-06',
      reference_type: 'synthetic',
      reference_id: id(20),
    };
    const value = reconstructReceivableLedger({
      source_state: 'COMPLETE',
      company_id: id(1),
      customer_id: id(41),
      as_of: '2026-11-05T01:00:00Z',
      expected_entry_count: 2,
      entries: [
        row,
        {
          ...row,
          id: id(44),
          posting_id: id(45),
          payment_allocation_id: id(5),
          amount_delta: '-0.25',
        },
      ],
    });
    expect(value).toMatchObject({
      status: 'KNOWN',
      basis: 'SIGNED_LEDGER_SNAPSHOT_ONLY',
      balance: '0.05',
      invoices: [{ sales_invoice_id: id(20), balance: '0.05', entry_count: 2 }],
    });
    expect(value).not.toHaveProperty('credit_allowed');
  });
  it('reconciles exact partial allocations by line without autoallocating or approving funds', () => {
    const s = snapshot(),
      old = structuredClone(s);
    const result = reconcilePaymentAllocationTotals(s);
    expect(result).toMatchObject({
      total_amount: '0.30',
      allocated_amount: '0.25',
      unallocated_amount: '0.05',
      posting_eligible: false,
      target_customer_verification: 'UNAVAILABLE',
    });
    expect(result.lines).toEqual([
      { payment_line_id: id(3), allocated_amount: '0.10', unallocated_amount: '0.00' },
      { payment_line_id: id(4), allocated_amount: '0.15', unallocated_amount: '0.05' },
    ]);
    expect(s).toEqual(old);
    expect(Object.isFrozen(result.lines)).toBe(true);
  });
  it('keeps an unallocated receipt distinct from zero payment and from automatic deposit', () => {
    const value = reconcilePaymentAllocationTotals({ ...snapshot(), allocations: [] });
    expect(value.allocated_amount).toBe('0.00');
    expect(value.unallocated_amount).toBe('0.30');
    expect(value.posting_eligible).toBe(false);
  });
  it('accepts one explicit deposit target and multiple allocations to the same invoice without inventing target authority', () => {
    const value = reconcilePaymentAllocationTotals({
      ...snapshot(),
      allocations: [
        alloc(5, id(3), '0.05'),
        alloc(6, id(3), '0.05'),
        alloc(7, id(4), '0.20', null, id(30)),
      ],
    });
    expect(value.allocated_amount).toBe('0.30');
    expect(value.posting_eligible).toBe(false);
    expect(value.target_customer_verification).toBe('UNAVAILABLE');
  });
  it('preserves full precision above Number safe integer and normalizes UUID identity', () => {
    const s = {
      company_id: id(1).toUpperCase(),
      receipt_id: id(2).toUpperCase(),
      total_amount: '99999999999999999.99',
      lines: [line(3, '99999999999999999.99')],
      allocations: [alloc(5, id(3), '99999999999999999.98')],
    };
    expect(reconcilePaymentAllocationTotals(s).unallocated_amount).toBe('0.01');
  });
  it.each([
    'two-targets',
    'no-target',
    'company',
    'line',
    'duplicate-id',
    'negative',
    'zero',
    'exponent',
    'precision',
    'same-line-over',
    'other-line-over',
    'receipt-mismatch',
    'missing',
    'forged-proof',
    'over-limit',
  ])('rejects %s rather than partial allocation success', (kind) => {
    const s: Record<string, unknown> = { ...snapshot() };
    if (kind === 'two-targets') s.allocations = [alloc(5, id(3), '0.10', id(20), id(30))];
    if (kind === 'no-target') s.allocations = [alloc(5, id(3), '0.10', null, null)];
    if (kind === 'company') s.allocations = [{ ...alloc(5, id(3), '0.10'), company_id: id(99) }];
    if (kind === 'line') s.allocations = [alloc(5, id(99), '0.10')];
    if (kind === 'duplicate-id') s.allocations = [alloc(5, id(3), '0.05'), alloc(5, id(4), '0.05')];
    if (kind === 'negative') s.allocations = [alloc(5, id(3), '-0.01')];
    if (kind === 'zero') s.allocations = [alloc(5, id(3), '0.00')];
    if (kind === 'exponent') s.allocations = [alloc(5, id(3), '1e2')];
    if (kind === 'precision') s.allocations = [alloc(5, id(3), '0.001')];
    if (kind === 'same-line-over')
      s.allocations = [alloc(5, id(3), '0.06'), alloc(6, id(3), '0.05')];
    if (kind === 'other-line-over') s.allocations = [alloc(5, id(3), '0.11')];
    if (kind === 'receipt-mismatch')
      s.lines = [{ ...line(3, '0.10'), payment_receipt_id: id(99) }, line(4, '0.20')];
    if (kind === 'missing') delete s.lines;
    if (kind === 'forged-proof') s.target_customer_verification = 'VERIFIED';
    if (kind === 'over-limit')
      s.allocations = Array.from({ length: 10001 }, (_, n) => alloc(n + 100, id(3), '0.01'));
    expect(() => reconcilePaymentAllocationTotals(s)).toThrow();
  });
  it('does not depend on input line or allocation order', () => {
    const s = snapshot();
    expect(
      reconcilePaymentAllocationTotals({
        ...s,
        lines: [...s.lines].reverse(),
        allocations: [...s.allocations].reverse(),
      }),
    ).toEqual(reconcilePaymentAllocationTotals(s));
  });
  it('defines canonical tables, tenant references, no invented ledger entry or payment status catalog (static)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000059_payment_allocation_ledgers.sql',
      'utf8',
    );
    for (const table of [
      'sales_invoices',
      'sales_invoice_items',
      'payment_allocations',
      'receivable_ledger',
      'customer_deposit_ledger',
    ])
      expect(sql).toContain(`CREATE TABLE ${table} (`);
    expect(sql).toContain('num_nonnulls(sales_invoice_id,customer_deposit_ledger_id)=1');
    expect(sql).toContain('REFERENCES payment_allocations(company_id,id)');
    expect(sql).toContain('UNIQUE(posting_id,sequence_no)');
    expect(sql).not.toMatch(
      /entry_type\s+varchar\(24\)\s+NOT NULL\s+DEFAULT|payment_status\s+varchar\(16\)\s+NOT NULL\s+DEFAULT/,
    );
    expect(sql).not.toMatch(
      /\bGRANT\s+(SELECT|INSERT|ALL)\b|INSERT\s+INTO\s+(roles|permissions|customers)/i,
    );
  });
  it('declares serialized line allocation cap and same-customer invoice/deposit binding, not cache-based outstanding (static)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000059_payment_allocation_ledgers.sql',
      'utf8',
    );
    expect(sql).toContain('FOR UPDATE OF l,r NOWAIT');
    expect(sql).toContain('allocated+NEW.amount>parent.amount');
    expect(sql).toContain("current_setting('transaction_isolation')<>'read committed'");
    expect(sql).toContain('UPDATE payment_receipts SET version_no=version_no+1');
    expect(sql).toContain('target.customer_id IS DISTINCT FROM parent.customer_id');
    expect(sql).toContain('target.sales_invoice_id IS DISTINCT FROM NEW.sales_invoice_id');
    expect(sql).not.toContain('SELECT remaining_amount_cache');
    expect(sql).not.toContain('SET paid_amount_cache');
  });
  it('declares nonnegative deposit under a customer barrier and append-only financial history (static, not PG proof)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000059_payment_allocation_ledgers.sql',
      'utf8',
    );
    expect(sql).toContain('id=NEW.customer_id FOR UPDATE NOWAIT');
    expect(sql).toContain('balance+NEW.amount_delta<0');
    for (const table of ['receivable_ledger', 'customer_deposit_ledger', 'payment_allocations']) {
      expect(sql).toContain(`BEFORE UPDATE OR DELETE ON ${table}`);
      expect(sql).toContain(`BEFORE TRUNCATE ON ${table}`);
    }
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('PaymentsModule');
    expect(
      readFileSync(
        'apps/api/src/modules/organization-context/organization-dependencies.service.ts',
        'utf8',
      ),
    ).toContain('throw deactivationUnknown()');
  });
});
