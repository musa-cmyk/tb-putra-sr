import { describe, expect, it } from 'vitest';
import { renderApprovedDemoSalesOrderNumber } from '../../src/modules/sales/sales-demo-number.js';

describe('PRD-SYS-001/BR-13 subset formatter nomor DEMO yang disetujui', () => {
  it('prefix dan enam digit awal tepat; sequence tidak terpotong setelah999999', () => {
    expect(renderApprovedDemoSalesOrderNumber('1')).toBe('DEMO-SAL-000001');
    expect(renderApprovedDemoSalesOrderNumber('2')).toBe('DEMO-SAL-000002');
    expect(renderApprovedDemoSalesOrderNumber('999999')).toBe('DEMO-SAL-999999');
    expect(renderApprovedDemoSalesOrderNumber('1000000')).toBe('DEMO-SAL-1000000');
  });
  it('counter besar tidak melalui Number atau kehilangan digit; muat varchar64', () => {
    const value = renderApprovedDemoSalesOrderNumber('9223372036854775807');
    expect(value).toBe('DEMO-SAL-9223372036854775807');
    expect(value.length).toBeLessThanOrEqual(64);
  });
  it('nilai counter berbeda tidak menjadi nomor sama; bukan bukti allocation concurrent', () => {
    const values = Array.from({ length: 100 }, (_, index) =>
      renderApprovedDemoSalesOrderNumber(String(index + 1)),
    );
    expect(new Set(values).size).toBe(100);
  });
  it.each(['0', '-1', '01', '1.0', '1e3', '', '9223372036854775808'])(
    'nilai counter noncanonical %j ditolak',
    (value) => {
      expect(() => renderApprovedDemoSalesOrderNumber(value)).toThrow();
    },
  );
});
