import { describe, expect, it } from 'vitest';
import { emptySalesFilters, salesFilterParams } from '../app/sales/orders/sales-filters';
describe('AC-SAL-01-04 UTC/rentang sebelum request', () => {
  it('mengirim timestamp UTC dan mempertahankan ID/status canonical', () => {
    const p = salesFilterParams(
      {
        ...emptySalesFilters,
        from: '2026-10-12T03:04',
        to: '2026-10-12T03:04',
        status: 'DRAFT',
        branch_id: 'cab',
        customer_id: 'pel',
      },
      null,
    );
    expect(p.get('from')).toBe('2026-10-12T03:04:00.000Z');
    expect(p.get('to')).toBe(p.get('from'));
    expect(p.get('status')).toBe('DRAFT');
    expect(p.get('branch_id')).toBe('cab');
  });
  it.each(['2026-02-30T12:00', '2026-10-12T25:00', '2026-10-12', 'not-a-date'])(
    'tanggal invalid %s ditolak',
    (from) => {
      expect(() => salesFilterParams({ ...emptySalesFilters, from }, null)).toThrow('INVALID_DATE');
    },
  );
  it('rentang terbalik ditolak tanpa mengubah isian', () => {
    const f = { ...emptySalesFilters, from: '2026-10-13T00:00', to: '2026-10-12T00:00' };
    expect(() => salesFilterParams(f, null)).toThrow('INVALID_RANGE');
    expect(f.to).toBe('2026-10-12T00:00');
  });
  it('reset kosong menghapus filter dan cursor', () => {
    expect([...salesFilterParams(emptySalesFilters, null)]).toEqual([['page_size', '25']]);
  });
});
