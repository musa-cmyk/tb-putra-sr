import { describe, expect, it } from 'vitest';
import { formatQuantity } from '../app/components/quantity';

// UI-POLISH-2: readable quantities without rounding the canonical decimal.
describe('formatQuantity', () => {
  it.each([
    ['1000.0000', '1.000', '1,000'],
    ['4.0000', '4', '4'],
    ['0.1000', '0,1', '0.1'],
    ['-0.0001', '-0,0001', '-0.0001'],
    ['0.0000', '0', '0'],
    ['-0.0000', '0', '0'],
    ['12.1250', '12,125', '12.125'],
    ['9007199254740991.1234', '9.007.199.254.740.991,1234', '9,007,199,254,740,991.1234'],
    ['1500', '1.500', '1,500'],
  ])('%s → %s (id) / %s (en)', (value, id, en) => {
    expect(formatQuantity(value, 'id-ID')).toBe(id);
    expect(formatQuantity(value, 'en-US')).toBe(en);
  });

  it('keeps every significant digit (no Number conversion)', () => {
    expect(formatQuantity('123456789012345678.000000000001', 'en-US')).toBe(
      '123,456,789,012,345,678.000000000001',
    );
  });

  it('leaves anything that is not a canonical decimal untouched', () => {
    expect(formatQuantity('1e3', 'id-ID')).toBe('1e3');
    expect(formatQuantity('—', 'id-ID')).toBe('—');
  });
});
