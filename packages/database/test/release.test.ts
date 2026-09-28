import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { executeDatabaseReleaseCli } from '../src/release-cli.js';
import {
  executeDatabaseRelease,
  type DatabaseReleaseLogEntry,
  type DatabaseReleaseOperations,
} from '../src/release.js';

interface TestContext {
  release_id: string;
}

function createOperations(
  overrides: Partial<DatabaseReleaseOperations<TestContext>> = {},
): DatabaseReleaseOperations<TestContext> & {
  precheck: ReturnType<typeof vi.fn>;
  migrate: ReturnType<typeof vi.fn>;
  verify: ReturnType<typeof vi.fn>;
} {
  const context = { release_id: 'test-release' };
  return {
    exclusive: (operation) => operation(context),
    precheck: vi.fn(() => Promise.resolve()),
    migrate: vi.fn(() => Promise.resolve(['000001_initial.sql'])),
    verify: vi.fn(() => Promise.resolve()),
    ...overrides,
  } as DatabaseReleaseOperations<TestContext> & {
    precheck: ReturnType<typeof vi.fn>;
    migrate: ReturnType<typeof vi.fn>;
    verify: ReturnType<typeof vi.fn>;
  };
}

describe('STG-5A database migration release gate', () => {
  it('runs precheck, migration, and canonical verification for a clean database', async () => {
    const order: string[] = [];
    const logs: DatabaseReleaseLogEntry[] = [];
    const operations = createOperations({
      precheck: vi.fn(() => {
        order.push('precheck');
        return Promise.resolve();
      }),
      migrate: vi.fn(() => {
        order.push('migrate');
        return Promise.resolve(['000001_initial.sql']);
      }),
      verify: vi.fn(() => {
        order.push('verify');
        return Promise.resolve();
      }),
    });

    await expect(executeDatabaseRelease(operations, (entry) => logs.push(entry))).resolves.toEqual({
      applied: ['000001_initial.sql'],
    });
    expect(order).toEqual(['precheck', 'migrate', 'verify']);
    expect(logs).toContainEqual({ stage: 'release', status: 'succeeded', applied_count: 1 });
  });

  it('allows an already-up-to-date release to be rerun safely', async () => {
    const operations = createOperations({ migrate: vi.fn(() => Promise.resolve([])) });

    await expect(executeDatabaseRelease(operations)).resolves.toEqual({ applied: [] });
    await expect(executeDatabaseRelease(operations)).resolves.toEqual({ applied: [] });

    expect(operations.precheck.mock.calls).toHaveLength(2);
    expect(operations.migrate.mock.calls).toHaveLength(2);
    expect(operations.verify.mock.calls).toHaveLength(2);
  });

  it('stops before migration when the database precheck is unavailable', async () => {
    const secret = 'postgresql://operator:password@private-host/staging';
    const logs: DatabaseReleaseLogEntry[] = [];
    const operations = createOperations({
      precheck: vi.fn(() => Promise.reject(new Error(secret))),
    });

    await expect(executeDatabaseRelease(operations, (entry) => logs.push(entry))).rejects.toThrow(
      secret,
    );
    expect(operations.migrate.mock.calls).toHaveLength(0);
    expect(operations.verify.mock.calls).toHaveLength(0);
    expect(JSON.stringify(logs)).not.toContain(secret);
  });

  it('stops immediately when a forward migration fails', async () => {
    const operations = createOperations({
      migrate: vi.fn(() => Promise.reject(new Error('migration failed'))),
    });

    await expect(executeDatabaseRelease(operations)).rejects.toThrow('migration failed');
    expect(operations.verify.mock.calls).toHaveLength(0);
  });

  it('fails closed on a committed migration checksum mismatch', async () => {
    const operations = createOperations({
      migrate: vi.fn(() => Promise.reject(new Error('Committed migration checksum changed'))),
    });

    await expect(executeDatabaseRelease(operations)).rejects.toThrow(
      'Committed migration checksum changed',
    );
    expect(operations.verify.mock.calls).toHaveLength(0);
  });

  it('returns a non-zero CLI result when post-migration verification fails', async () => {
    const secret = 'postgresql://operator:secret@internal-db/staging';
    const stdout: string[] = [];
    const stderr: string[] = [];
    const close = vi.fn(() => Promise.resolve());
    const operations = createOperations({
      verify: vi.fn(() => Promise.reject(new Error(secret))),
    });

    const exitCode = await executeDatabaseReleaseCli({
      connectionString: secret,
      createRuntime: () => ({
        run: (logger) => executeDatabaseRelease(operations, logger),
        close,
      }),
      stdout: { write: (value) => stdout.push(value) },
      stderr: { write: (value) => stderr.push(value) },
    });

    expect(exitCode).toBe(1);
    expect(close.mock.calls).toHaveLength(1);
    expect(`${stdout.join('')} ${stderr.join('')}`).not.toContain(secret);
    expect(stderr).toEqual(['{"stage":"database_release","status":"failed"}\n']);
  });

  it('serializes concurrent release attempts across the entire gate', async () => {
    const context = { release_id: 'serialized-release' };
    let lockTail = Promise.resolve();
    let activeReleases = 0;
    let maximumActiveReleases = 0;
    const exclusive = async <T>(operation: (locked: TestContext) => Promise<T>): Promise<T> => {
      const previous = lockTail;
      let unlock = () => undefined;
      lockTail = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      await previous;
      activeReleases += 1;
      maximumActiveReleases = Math.max(maximumActiveReleases, activeReleases);
      try {
        return await operation(context);
      } finally {
        activeReleases -= 1;
        unlock();
      }
    };
    const operations = createOperations({
      exclusive,
      precheck: vi.fn(async () => delay(5)),
      migrate: vi.fn(() => Promise.resolve([])),
    });

    await Promise.all([executeDatabaseRelease(operations), executeDatabaseRelease(operations)]);

    expect(maximumActiveReleases).toBe(1);
    expect(operations.verify.mock.calls).toHaveLength(2);
  });

  it('returns failure without creating a runtime when DATABASE_URL is absent', async () => {
    const stderr: string[] = [];
    const createRuntime = vi.fn();

    const exitCode = await executeDatabaseReleaseCli({
      connectionString: undefined,
      createRuntime,
      stdout: { write: vi.fn() },
      stderr: { write: (value) => stderr.push(value) },
    });

    expect(exitCode).toBe(1);
    expect(createRuntime.mock.calls).toHaveLength(0);
    expect(stderr).toEqual(['{"stage":"database_release","status":"failed"}\n']);
  });
});
