import { describe, it, expect } from 'vitest';
import { syntheticPng } from '../helpers/synthetic-png.js';
import { pngCrc, verifyDemoPng } from '../../src/modules/files-reporting/demo-png.js';
describe('ATT-SALES-DEMO-01 validasi PNG bounded', () => {
  it('CRC mengikuti vektor standar dan PNG sintetis diterima', () => {
    expect(pngCrc(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(verifyDemoPng(syntheticPng())).toBe('image/png');
  });
  it('ekstensi atau signature saja tidak membuktikan gambar; trailing/CRC/ukuran ditolak', () => {
    for (const bytes of [
      Buffer.from('bukan PNG'),
      Buffer.from('89504e470d0a1a0a', 'hex'),
      Buffer.concat([syntheticPng(), Buffer.from('tambahan')]),
      Buffer.alloc(1048577),
    ])
      expect(() => verifyDemoPng(bytes)).toThrow();
    const corrupt = Buffer.from(syntheticPng());
    corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
    expect(() => verifyDemoPng(corrupt)).toThrow();
  });
  it('dimensi/beban decode berlebih ditolak meskipun CRC header cocok', () => {
    const bomb = Buffer.from(syntheticPng());
    bomb.writeUInt32BE(1000000, 16);
    bomb.writeUInt32BE(pngCrc(bomb.subarray(12, 29)), 29);
    expect(() => verifyDemoPng(bomb)).toThrow();
  });
});
