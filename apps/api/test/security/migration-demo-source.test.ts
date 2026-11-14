import { describe, expect, it } from 'vitest';
import {
  parseScannedSource,
  csvCell,
  stableJson,
  MAX_SOURCE_BYTES,
} from '../../src/modules/migration-demo/migration.schemas.js';
import {
  capacityAllowsScan,
  demoStorageBudget,
} from '../../src/modules/migration-demo/demo-resource-guard.js';

const product = {
  source_record_id: 'DEMO-P1',
  code: ' semen ',
  name: 'Semen',
  category_id: '11111111-1111-4111-8111-111111111111',
};
const source = () => ({
  schema_version: 1,
  source_system: 'DEMO',
  source_version: '1',
  products: [product],
  skus: [],
});
const parse = (value: unknown) => parseScannedSource(Buffer.from(JSON.stringify(value)));

describe('MIG-AC-002/003/004: struktur sumber setelah scan, bukan bukti pemindaian', () => {
  it('menjaga nilai asli sebelum normalisasi domain', () => {
    expect(parse(source()).products[0]?.code).toBe(' semen ');
  });
  it('menerima batas 100 baris', () => {
    expect(
      parse({
        ...source(),
        products: Array.from({ length: 100 }, (_, i) => ({
          ...product,
          source_record_id: `DEMO-${i}`,
        })),
      }).products,
    ).toHaveLength(100);
  });
  it.each([0, 101])('menolak jumlah %i baris', (count) => {
    expect(() =>
      parse({ ...source(), products: Array.from({ length: count }, () => product) }),
    ).toThrow();
  });
  it.each(['price', 'company_id', 'scan_status', 'target_id'])(
    'menolak field sumber %s',
    (field) => {
      expect(() =>
        parse({ ...source(), products: [{ ...product, [field]: 'injected' }] }),
      ).toThrow();
    },
  );
  it.each(['schema_version', 'products'])('menolak duplicate key %s', (key) => {
    const text = JSON.stringify(source());
    expect(() => parseScannedSource(Buffer.from(text.slice(0, -1) + `,"${key}":null}`))).toThrow();
  });
  it.each(['__proto__', 'constructor', 'prototype'])('menolak key berbahaya %s', (key) => {
    expect(() => parseScannedSource(Buffer.from(`{"${key}":{}}`))).toThrow();
  });
  it('menolak UTF-8 rusak', () => {
    expect(() => parseScannedSource(Buffer.from([0xc3, 0x28]))).toThrow();
  });
  it('menolak BOM', () => {
    expect(() =>
      parseScannedSource(
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(source()))]),
      ),
    ).toThrow();
  });
  it('menolak byte di atas 1 MiB', () => {
    expect(() => parseScannedSource(Buffer.alloc(MAX_SOURCE_BYTES + 1, 32))).toThrow();
  });
  it('menolak source non-DEMO dan flag SKU di luar kontrak', () => {
    expect(() => parse({ ...source(), source_system: 'LEGACY' })).toThrow();
    expect(() =>
      parse({
        ...source(),
        skus: [
          {
            source_record_id: 'DEMO-S1',
            product_source_record_id: 'DEMO-P1',
            sku: 'SKU',
            base_unit_id: product.category_id,
            sales_enabled: false,
          },
        ],
      }),
    ).toThrow();
  });
  it('membekukan hash struktur tanpa bergantung urutan key JSONB', () => {
    expect(stableJson({ z: 1, a: [{ y: 3, x: 2 }] })).toBe(
      stableJson({ a: [{ x: 2, y: 3 }], z: 1 }),
    );
  });
});
describe('CTL-10 CSV privat dan batas kapasitas', () => {
  it.each(['=1+1', '+SUM(A1)', '-1', '@A1', ' \t=1'])('menetralkan formula %s', (value) => {
    expect(csvCell(value)).toBe('"\'' + value + '"');
  });
  it('mengutip delimiter, newline, dan kutip', () => {
    expect(csvCell('a,"b\nc')).toBe('"a,""b\nc"');
  });
  const capacity = {
    ram: 6 * 1024 ** 3,
    freeC: demoStorageBudget.originalC + demoStorageBudget.userRecoveryC,
    freeD: demoStorageBudget.originalD,
  };
  it('menerima batas minimum RAM', () => {
    expect(capacityAllowsScan(capacity)).toBe(true);
  });
  it('menolak RAM kurang satu byte', () => {
    expect(capacityAllowsScan({ ...capacity, ram: capacity.ram - 1 })).toBe(false);
  });
  it('tidak mengubah pembersihan pengguna menjadi tambahan budget', () => {
    expect(
      capacityAllowsScan({ ...capacity, freeC: capacity.freeC - demoStorageBudget.maxGrowthC - 1 }),
    ).toBe(false);
  });
  it('menolak budget D terlampaui', () => {
    expect(
      capacityAllowsScan({ ...capacity, freeD: capacity.freeD - demoStorageBudget.maxGrowthD - 1 }),
    ).toBe(false);
  });
  it('menolak pembacaan kapasitas yang gagal', () => {
    expect(capacityAllowsScan({ ...capacity, ram: NaN })).toBe(false);
  });
  it('memakai cap owner D7 GiB tanpa mengubah baseline dan anggaran C', () => {
    expect(demoStorageBudget).toEqual({
      originalC: 23_016_873_984,
      originalD: 19_466_752_000,
      userRecoveryC: 4_127_875_072,
      maxGrowthC: 5 * 1024 ** 3,
      maxGrowthD: 7 * 1024 ** 3,
    });
  });
  it('menerima pertumbuhan D6,5 GiB sesuai keputusan owner terbaru', () => {
    expect(capacityAllowsScan({ ...capacity, freeD: capacity.freeD - 6.5 * 1024 ** 3 })).toBe(true);
  });
  it('menerima pertumbuhan tepat D7 GiB dengan RAM minimum6 GiB', () => {
    expect(capacityAllowsScan({ ...capacity, freeD: capacity.freeD - 7 * 1024 ** 3 })).toBe(true);
  });
  it('menolak pertumbuhan D7 GiB ditambah satu byte', () => {
    expect(capacityAllowsScan({ ...capacity, freeD: capacity.freeD - 7 * 1024 ** 3 - 1 })).toBe(
      false,
    );
  });
  it('tetap menolak RAM6 GiB kurang satu byte walaupun pertumbuhan D6,5 GiB sah', () => {
    expect(
      capacityAllowsScan({
        ...capacity,
        ram: 6 * 1024 ** 3 - 1,
        freeD: capacity.freeD - 6.5 * 1024 ** 3,
      }),
    ).toBe(false);
  });
  it('tetap menolak D kosong kurang dari10 GiB', () => {
    expect(capacityAllowsScan({ ...capacity, freeD: 10 * 1024 ** 3 - 1 })).toBe(false);
  });
});
