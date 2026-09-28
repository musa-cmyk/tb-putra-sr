import type { MigrationManifestEntry, MigrationVerifier } from '@tbpsr/database';
import { createMigrationVerifier, loadMigrationManifest } from '@tbpsr/database';
import type { Pool } from 'pg';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/common/contracts.js';
import { HealthController } from '../../src/modules/health/health.controller.js';

interface FakePool {
  pool: Pool;
  query: ReturnType<typeof vi.fn>;
}

function fakePool(
  migrations: ReadonlyArray<Pick<MigrationManifestEntry, 'version' | 'checksum'>>,
  failure?: { probe?: Error; metadata?: Error },
): FakePool {
  const query = vi.fn((statement: string) => {
    if (statement === 'SELECT 1') {
      return failure?.probe
        ? Promise.reject(failure.probe)
        : Promise.resolve({ rows: [{ '?column?': 1 }] });
    }
    if (statement === 'SELECT version, checksum FROM schema_migrations') {
      return failure?.metadata
        ? Promise.reject(failure.metadata)
        : Promise.resolve({ rows: migrations });
    }
    return Promise.reject(new Error('Unexpected readiness query'));
  });
  return { pool: { query } as unknown as Pool, query };
}

async function expectUnavailable(promise: Promise<unknown>, secret?: string): Promise<void> {
  try {
    await promise;
    throw new Error('Expected readiness to fail');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service is not ready',
      retryable: true,
    });
    if (secret) expect(String(error)).not.toContain(secret);
  }
}

describe('STG-4A API migration-aware readiness', () => {
  let manifest: MigrationManifestEntry[];

  beforeAll(async () => {
    manifest = await loadMigrationManifest();
  });

  it('keeps liveness process-only when database readiness is unavailable', () => {
    const unavailable = fakePool([], { probe: new Error('database unavailable') });
    const verifier = vi.fn<MigrationVerifier>(() => Promise.reject(new Error('not ready')));
    const controller = new HealthController(unavailable.pool, verifier);

    expect(controller.live()).toEqual({ status: 'ok' });
    expect(unavailable.query.mock.calls).toHaveLength(0);
    expect(verifier).not.toHaveBeenCalled();
  });

  it('reports ready with the current committed migration manifest', async () => {
    const current = fakePool(manifest);
    const controller = new HealthController(current.pool, createMigrationVerifier());

    await expect(controller.ready()).resolves.toEqual({
      status: 'ok',
      dependencies: { database: 'ok', migrations: 'ok' },
    });
  });

  it('fails closed when PostgreSQL connectivity is unavailable', async () => {
    const secret = 'postgresql://user:password@private-db/internal';
    const unavailable = fakePool(manifest, { probe: new Error(secret) });
    const controller = new HealthController(unavailable.pool, createMigrationVerifier());

    await expectUnavailable(controller.ready(), secret);
    expect(unavailable.query.mock.calls).toHaveLength(1);
  });

  it('fails closed when migration metadata cannot be read', async () => {
    const secret = 'SELECT secret FROM internal_metadata';
    const unreadable = fakePool(manifest, { metadata: new Error(secret) });
    const controller = new HealthController(unreadable.pool, createMigrationVerifier());

    await expectUnavailable(controller.ready(), secret);
  });

  it('fails closed when a required committed migration is missing', async () => {
    const missing = fakePool(manifest.slice(1));
    const controller = new HealthController(missing.pool, createMigrationVerifier());

    await expectUnavailable(controller.ready());
  });

  it('fails closed when a committed migration checksum is invalid', async () => {
    const [first, ...remaining] = manifest;
    if (!first) throw new Error('Expected at least one committed migration');
    const invalid = fakePool([{ ...first, checksum: '0'.repeat(64) }, ...remaining]);
    const controller = new HealthController(invalid.pool, createMigrationVerifier());

    await expectUnavailable(controller.ready(), first.name);
  });

  it('uses read-only bounded metadata queries and does not mutate migration state', async () => {
    const current = fakePool(manifest);
    const controller = new HealthController(current.pool, createMigrationVerifier());

    await controller.ready();

    const statements = current.query.mock.calls.map(([statement]) => String(statement));
    expect(statements).toEqual(['SELECT 1', 'SELECT version, checksum FROM schema_migrations']);
    expect(statements.every((statement) => /^SELECT\b/.test(statement))).toBe(true);
  });
});
