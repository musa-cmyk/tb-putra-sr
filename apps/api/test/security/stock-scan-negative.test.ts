import 'reflect-metadata';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { StockFilesRuntime } from '../../src/modules/stock-demo-report/stock-files.runtime.js';
import { digest } from '../../src/modules/migration-demo/migration.schemas.js';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
describe('RPT-STK-AC-016 protokol negatif; tidak menerima CLEAN mock', () => {
  it.each(['stale', 'future', 'engine', 'unverified', 'infected', 'skipped', 'timeout'] as const)(
    'menolak %s sebelum output accepted',
    async (scenario) => {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('DATABASE_URL', 'postgresql://synthetic@127.0.0.1/tbpsr_demo_stock_negative_test');
      vi.stubEnv('TBPSR_DEMO_STOCK_RUN', 'negative_test');
      vi.stubEnv('TBPSR_DEMO_CLAM_VOLUME', 'tbpsr_demo_clamav_negative_test');
      const files = new StockFilesRuntime(),
        bytes = Buffer.from(
          '"record_type","report_code",\r\n"METADATA","INVENTORY_STOCK_QUANTITY_V1",\r\n',
        ),
        expected = { byte_size: bytes.length, sha256: digest(bytes) };
      const probe = files as unknown as {
        assertScanCapacity(): Promise<void>;
        path(key: string): Promise<string>;
        command(args: string[]): Promise<{ stdout: string; stderr: string }>;
      };
      vi.spyOn(probe, 'assertScanCapacity').mockResolvedValue();
      vi.spyOn(probe, 'path').mockResolvedValue('C:/fixture/source.csv');
      vi.spyOn(files, 'get').mockResolvedValue(bytes);
      const built = new Date(
        Date.now() +
          (scenario === 'future' ? 3600000 : scenario === 'stale' ? -25 * 3600000 : -3600000),
      ).toISOString();
      const stdout = `ClamAV ${scenario === 'engine' ? '1.5.5' : '1.5.4'}/28152/\nBuild time: ${built}\n${scenario === 'unverified' ? 'Unverified' : 'Verification OK.'}\nScanned files: ${scenario === 'skipped' ? 0 : 1}\nInfected files: ${scenario === 'infected' ? 1 : 0}\n/source.bin: OK\n`;
      vi.spyOn(probe, 'command').mockImplementation((args) =>
        args[0] === 'volume'
          ? Promise.resolve({ stdout: 'demo-scanner', stderr: '' })
          : args[0] === 'run' && scenario === 'timeout'
            ? Promise.reject(Error('fixture timeout'))
            : Promise.resolve({ stdout, stderr: '' }),
      );
      await expect(
        files.scan(
          '00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.blob',
          expected,
          'text/csv',
        ),
      ).rejects.toThrow();
    },
  );
  it('profil stok tidak dapat memakai database/import/prod/remote yang lain', () => {
    vi.stubEnv('TBPSR_DEMO_STOCK_RUN', 'negative_test');
    vi.stubEnv('NODE_ENV', 'test');
    for (const database of [
      'tbpsr_demo_stock_other',
      'tbpsr_demo_import_negative_test',
      'tbpsr_uat',
    ]) {
      vi.stubEnv('DATABASE_URL', 'postgresql://synthetic@127.0.0.1/' + database);
      expect(new StockFilesRuntime().enabled).toBe(false);
    }
    vi.stubEnv(
      'DATABASE_URL',
      'postgresql://synthetic@example.invalid/tbpsr_demo_stock_negative_test',
    );
    expect(new StockFilesRuntime().enabled).toBe(false);
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic@127.0.0.1/tbpsr_demo_stock_negative_test');
    vi.stubEnv('NODE_ENV', 'production');
    expect(new StockFilesRuntime().enabled).toBe(false);
  });
});
