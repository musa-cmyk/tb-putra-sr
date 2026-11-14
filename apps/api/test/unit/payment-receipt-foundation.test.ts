import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reconcilePaymentLineTotals } from '../../src/modules/payments/payment-line-totals.js';

const id = (n: number) => `ce000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (n: number, amount: string) => ({
  id: id(n),
  company_id: id(1),
  payment_receipt_id: id(2),
  line_no: n,
  amount,
});
const snapshot = () => ({
  company_id: id(1),
  receipt_id: id(2),
  total_amount: '0.30',
  lines: [line(3, '0.10'), line(4, '0.20')],
});
describe('PRD-PAY001/004, DB payment receipt/line amount foundation (source only)', () => {
  it('sums mixed line amounts exactly without claiming posting eligibility or physical cash', () => {
    const s = snapshot(),
      before = structuredClone(s);
    expect(reconcilePaymentLineTotals(s)).toEqual({
      total_amount: '0.30',
      line_count: 2,
      validation_scope: 'LINE_TOTAL_AND_IDENTITY',
      posting_eligible: false,
    });
    expect(s).toEqual(before);
  });
  it('preserves the full decimal(19,2) boundary and arbitrary unique line order', () => {
    expect(
      reconcilePaymentLineTotals({
        ...snapshot(),
        total_amount: '99999999999999999.99',
        lines: [line(10, '99999999999999999.98'), line(7, '0.01')],
      }).total_amount,
    ).toBe('99999999999999999.99');
  });
  it.each(['', '0.00', '-1.00', '1', '1e2', 'NaN', '0.001', '100000000000000000.00'])(
    'rejects noncanonical/nonpositive line amount %j',
    (amount) => {
      try {
        reconcilePaymentLineTotals({ ...snapshot(), lines: [line(3, amount)] });
        throw new Error('Expected a payment validation failure');
      } catch (error) {
        expect(error).toMatchObject({
          code: 'VALIDATION_FAILED',
          fieldErrors: [{ field: 'lines', code: 'INVALID_PAYMENT_LINES' }],
        });
      }
    },
  );
  it.each(['0.00', '-1.00', '0.31', '0.29'])(
    'rejects invalid or mismatched receipt total %s',
    (total) =>
      expect(() => reconcilePaymentLineTotals({ ...snapshot(), total_amount: total })).toThrow(),
  );
  it.each([
    'company',
    'receipt',
    'id',
    'line-number',
    'missing',
    'partial',
    'permission',
    'over-limit',
  ])('withholds %s input instead of partial success', (kind) => {
    const s: Record<string, unknown> = { ...snapshot() };
    if (kind === 'company') s.lines = [{ ...line(3, '0.30'), company_id: id(99) }];
    if (kind === 'receipt') s.lines = [{ ...line(3, '0.30'), payment_receipt_id: id(99) }];
    if (kind === 'id') s.lines = [line(3, '0.10'), { ...line(4, '0.20'), id: id(3) }];
    if (kind === 'line-number') s.lines = [line(3, '0.10'), { ...line(4, '0.20'), line_no: 3 }];
    if (kind === 'missing') delete s.lines;
    if (kind === 'partial') s.lines = [];
    if (kind === 'permission') s.posting_eligible = true;
    if (kind === 'over-limit')
      s.lines = Array.from({ length: 10001 }, (_, n) => line(n + 3, '0.01'));
    expect(() => reconcilePaymentLineTotals(s)).toThrow();
  });
  it('does not permit floating-point aggregate overflow', () => {
    expect(() =>
      reconcilePaymentLineTotals({
        ...snapshot(),
        total_amount: '99999999999999999.99',
        lines: [line(3, '99999999999999999.99'), line(4, '0.01')],
      }),
    ).toThrow();
  });
  it('normalizes UUID case before duplicate/binding comparison', () => {
    const s = snapshot();
    expect(
      reconcilePaymentLineTotals({
        ...s,
        company_id: s.company_id.toUpperCase(),
        receipt_id: s.receipt_id.toUpperCase(),
      }),
    ).toMatchObject({ posting_eligible: false });
  });
  it('declares exact canonical tables, tenant FKs, methods and receipt states without seeds/grants (static)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000058_payment_receipt_foundation.sql',
      'utf8',
    );
    for (const table of ['payment_methods', 'banks', 'payment_receipts', 'payment_lines'])
      expect(sql).toContain(`CREATE TABLE ${table} (`);
    expect(sql).toContain("'DRAFT','PENDING_VERIFICATION','VERIFIED','POSTED','FAILED','REVERSED'");
    expect(sql).toContain(
      "'CASH','BANK_TRANSFER','QRIS','CARD','GIRO','DEPOSIT','RECEIVABLE','POINTS','OTHER'",
    );
    for (const target of [
      'customers',
      'users',
      'cash_sessions',
      'payment_methods',
      'banks',
      'attachments',
    ])
      expect(sql).toContain(`REFERENCES ${target}(company_id,id)`);
    expect(sql).toContain('UNIQUE(payment_receipt_id,line_no)');
    expect(sql).toContain('numeric(19,2)');
    expect(sql).not.toMatch(
      /\bGRANT\s+(SELECT|INSERT|ALL)\b|INSERT\s+INTO\s+(roles|permissions|payment_methods|banks)/i,
    );
  });
  it('declares deferred sum, line/header locking and verified/posted history guards (static, not PG proof)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000058_payment_receipt_foundation.sql',
      'utf8',
    );
    expect(sql).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(sql).toContain('line_total IS DISTINCT FROM header_total');
    expect(sql).toContain('FOR UPDATE NOWAIT');
    expect(sql).toContain('lock_payment_cash_session');
    expect(sql).toContain("cash.status<>'OPEN'");
    expect(sql).toContain("parent.status NOT IN ('DRAFT','PENDING_VERIFICATION')");
    expect(sql).toContain('method.requires_reference');
    expect(sql).toContain('version_no=version_no+1');
    expect(sql).toContain('BEFORE TRUNCATE ON payment_receipts');
    expect(sql).toContain('BEFORE TRUNCATE ON payment_lines');
    expect(sql).not.toContain('SET expected_amount_cache');
  });
  it('does not freeze the derived allocation cache or require an open historical drawer for PAY10 (static)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000058_payment_receipt_foundation.sql',
      'utf8',
    );
    const immutable = sql.slice(
      sql.indexOf("IF OLD.status IN ('POSTED','REVERSED')"),
      sql.indexOf("IF TG_OP='UPDATE' AND OLD.status IN"),
    );
    expect(immutable).not.toContain('unallocated_amount_cache');
    expect(sql).toContain('NEW.cash_session_id,NEW.branch_id,false');
    expect(sql).toContain('NEW.cash_session_id,NEW.branch_id,true');
  });
  it('keeps settlement status undefined by business policy and CMD04 unregistered (static)', () => {
    const sql = readFileSync(
      'packages/database/migrations/000058_payment_receipt_foundation.sql',
      'utf8',
    );
    expect(sql).toContain('settlement_status varchar(16) NOT NULL');
    expect(sql).not.toMatch(/settlement_status\s+varchar\(16\)\s+NOT NULL\s+DEFAULT/);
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
