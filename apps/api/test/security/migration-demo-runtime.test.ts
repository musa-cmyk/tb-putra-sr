import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoFilesRuntime } from '../../src/modules/migration-demo/demo-files.runtime.js';

afterEach(() => vi.unstubAllEnvs());
describe('Runtime DEMO hanya untuk identitas fixture yang sama', () => {
  it.each([
    ['test', '127.0.0.1', 'tbpsr_demo_import_test_run', true],
    ['test', '127.0.0.1', 'tbpsr_demo_import_other_run', false],
    ['test', '127.0.0.1', 'tbpsr_uat', false],
    ['test', 'example.invalid', 'tbpsr_demo_import_test_run', false],
    ['production', '127.0.0.1', 'tbpsr_demo_import_test_run', false],
  ] as const)('%s / %s / %s', (mode, host, database, enabled) => {
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv('TBPSR_DEMO_IMPORT_RUN', 'test_run');
    vi.stubEnv('DATABASE_URL', `postgresql://synthetic@${host}/${database}`);
    expect(new DemoFilesRuntime().enabled).toBe(enabled);
  });
});
