import { get } from 'node:http';
import type { MigrationManifestEntry, MigrationVerifier } from '@tbpsr/database';
import { createMigrationVerifier, loadMigrationManifest } from '@tbpsr/database';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createWorkerHealthServer, type WorkerHealthServer } from '../src/worker-health.js';
import { createWorkerLifecycle } from '../src/worker-lifecycle.js';

interface HealthResponse {
  statusCode: number;
  body: string;
}

interface FakePool {
  pool: Parameters<MigrationVerifier>[0];
  query: ReturnType<typeof vi.fn>;
}

function fakePool(
  migrations: ReadonlyArray<Pick<MigrationManifestEntry, 'version' | 'checksum'>>,
  failure?: Error,
): FakePool {
  const query = vi.fn((statement: string) => {
    if (statement === 'SELECT 1') {
      return failure ? Promise.reject(failure) : Promise.resolve({ rows: [{ '?column?': 1 }] });
    }
    if (statement === 'SELECT version, checksum FROM schema_migrations') {
      return Promise.resolve({ rows: migrations });
    }
    return Promise.reject(new Error('Unexpected worker health query'));
  });
  return { pool: { query } as unknown as Parameters<MigrationVerifier>[0], query };
}

function request(port: number, path: string): Promise<HealthResponse> {
  return new Promise((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path }, (response) => {
      response.setEncoding('utf8');
      let body = '';
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, body }));
    });
    request.on('error', reject);
  });
}

async function startHealth(pool: Parameters<MigrationVerifier>[0]): Promise<WorkerHealthServer> {
  const health = createWorkerHealthServer({
    pool,
    port: 0,
    host: '127.0.0.1',
    verifyMigrations: createMigrationVerifier(),
  });
  await health.start();
  return health;
}

describe('STG-4B1 worker health and readiness', () => {
  let manifest: MigrationManifestEntry[];

  beforeAll(async () => {
    manifest = await loadMigrationManifest();
  });

  it('serves process liveness without consulting PostgreSQL readiness', async () => {
    const secret = 'postgresql://worker:secret@private-db/internal';
    const unavailable = fakePool(manifest, new Error(secret));
    const health = await startHealth(unavailable.pool);
    try {
      const response = await request(health.port(), '/health/live');
      expect(response).toEqual({ statusCode: 200, body: '{"status":"ok"}' });
      expect(unavailable.query.mock.calls).toHaveLength(0);
    } finally {
      await health.close();
    }
  });

  it('reports ready only after startup with current committed migrations', async () => {
    const current = fakePool(manifest);
    const health = await startHealth(current.pool);
    try {
      expect(await request(health.port(), '/health/ready')).toEqual({
        statusCode: 503,
        body: '{"status":"unavailable"}',
      });
      health.markStarted();
      expect(await request(health.port(), '/health/ready')).toEqual({
        statusCode: 200,
        body: '{"status":"ok"}',
      });
    } finally {
      await health.close();
    }
  });

  it('fails readiness without leaking a database connectivity error', async () => {
    const secret = 'postgresql://worker:password@secret-host/database';
    const unavailable = fakePool(manifest, new Error(secret));
    const health = await startHealth(unavailable.pool);
    health.markStarted();
    try {
      const response = await request(health.port(), '/health/ready');
      expect(response.statusCode).toBe(503);
      expect(response.body).toBe('{"status":"unavailable"}');
      expect(response.body).not.toContain(secret);
    } finally {
      await health.close();
    }
  });

  it('fails readiness when committed migration verification mismatches', async () => {
    const [first, ...remaining] = manifest;
    if (!first) throw new Error('Expected at least one committed migration');
    const mismatch = fakePool([{ ...first, checksum: '0'.repeat(64) }, ...remaining]);
    const health = await startHealth(mismatch.pool);
    health.markStarted();
    try {
      expect(await request(health.port(), '/health/ready')).toEqual({
        statusCode: 503,
        body: '{"status":"unavailable"}',
      });
    } finally {
      await health.close();
    }
  });

  it('becomes not ready as soon as shutdown begins', async () => {
    const current = fakePool(manifest);
    const health = await startHealth(current.pool);
    health.markStarted();
    try {
      health.beginShutdown();
      expect(await request(health.port(), '/health/ready')).toEqual({
        statusCode: 503,
        body: '{"status":"unavailable"}',
      });
    } finally {
      await health.close();
    }
  });

  it('closes health traffic during worker lifecycle shutdown without changing maintenance', async () => {
    const current = fakePool(manifest);
    const health = createWorkerHealthServer({
      pool: current.pool,
      port: 0,
      host: '127.0.0.1',
      verifyMigrations: createMigrationVerifier(),
    });
    const runMaintenance = vi.fn(() => Promise.resolve({ completed: 1 }));
    const destroy = vi.fn(() => Promise.resolve());
    const lifecycle = createWorkerLifecycle({
      database: { destroy },
      healthServer: health,
      intervalMs: 60_000,
      logger: { info: vi.fn(), error: vi.fn() },
      runMaintenance,
    });
    await lifecycle.start();
    const port = health.port();

    await lifecycle.shutdown();

    await expect(request(port, '/health/live')).rejects.toBeDefined();
    expect(runMaintenance).toHaveBeenCalledTimes(1);
    expect(destroy.mock.calls).toHaveLength(1);
  });
});
