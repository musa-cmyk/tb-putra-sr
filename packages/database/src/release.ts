import type { Pool, PoolClient } from 'pg';
import {
  committedMigrationsDirectory,
  precheckMigrationRelease,
  runMigrationsOnConnection,
  verifyMigrationsOnConnection,
  withMigrationLock,
} from './migrate.js';

export type DatabaseReleaseStage = 'release' | 'precheck' | 'migrate' | 'verify';

export interface DatabaseReleaseLogEntry {
  stage: DatabaseReleaseStage;
  status: 'started' | 'succeeded' | 'failed';
  applied_count?: number;
}

export type DatabaseReleaseLogger = (entry: DatabaseReleaseLogEntry) => void;

export interface DatabaseReleaseOperations<Context> {
  exclusive<T>(operation: (context: Context) => Promise<T>): Promise<T>;
  precheck(context: Context): Promise<void>;
  migrate(context: Context): Promise<string[]>;
  verify(context: Context): Promise<void>;
}

async function runStage<T>(
  stage: Exclude<DatabaseReleaseStage, 'release'>,
  logger: DatabaseReleaseLogger,
  operation: () => Promise<T>,
): Promise<T> {
  logger({ stage, status: 'started' });
  try {
    const result = await operation();
    logger({
      stage,
      status: 'succeeded',
      ...(stage === 'migrate' && Array.isArray(result) ? { applied_count: result.length } : {}),
    });
    return result;
  } catch (error) {
    logger({ stage, status: 'failed' });
    throw error;
  }
}

export async function executeDatabaseRelease<Context>(
  operations: DatabaseReleaseOperations<Context>,
  logger: DatabaseReleaseLogger = () => undefined,
): Promise<{ applied: string[] }> {
  logger({ stage: 'release', status: 'started' });
  try {
    const result = await operations.exclusive(async (context) => {
      await runStage('precheck', logger, () => operations.precheck(context));
      const applied = await runStage('migrate', logger, () => operations.migrate(context));
      await runStage('verify', logger, () => operations.verify(context));
      return { applied };
    });
    logger({ stage: 'release', status: 'succeeded', applied_count: result.applied.length });
    return result;
  } catch (error) {
    logger({ stage: 'release', status: 'failed' });
    throw error;
  }
}

export async function runDatabaseRelease(
  pool: Pool,
  directory = committedMigrationsDirectory(),
  logger: DatabaseReleaseLogger = () => undefined,
): Promise<{ applied: string[] }> {
  const operations: DatabaseReleaseOperations<PoolClient> = {
    exclusive: (operation) => withMigrationLock(pool, operation),
    precheck: precheckMigrationRelease,
    migrate: (client) => runMigrationsOnConnection(client, directory),
    verify: (client) => verifyMigrationsOnConnection(client, directory),
  };
  return executeDatabaseRelease(operations, logger);
}
