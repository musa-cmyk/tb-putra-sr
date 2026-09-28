import { loadOutboxDispatcherConfig } from '@tbpsr/config';
import {
  createDatabase,
  createMigrationVerifier,
  createPool,
  type Database,
  type JsonValue,
} from '@tbpsr/database';
import { logger } from '@tbpsr/observability';
import { sql } from 'kysely';
import {
  createDispatcherLifecycle,
  installDispatcherSignalHandlers,
  type DispatcherLifecycle,
  type DispatcherLifecycleOptions,
  type DispatcherSignalSource,
} from './dispatcher-lifecycle.js';
import { createDispatcherHealthServer } from './dispatcher-health.js';

interface PendingEvent {
  id: string;
  company_id: string;
  event_type: string;
  payload_json: JsonValue;
  attempt_count: number;
}
export type EventSink = (event: PendingEvent) => Promise<void>;

export async function dispatchOnce(
  db: Database,
  sink: EventSink,
  limit = 50,
): Promise<{ published: number; failed: number }> {
  const selected = await db.transaction().execute(async (trx) => {
    const result = await sql<PendingEvent>`
      SELECT id, company_id, event_type, payload_json, attempt_count FROM outbox_events
      WHERE published_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at<=now())
      ORDER BY occurred_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED
    `.execute(trx);
    for (const row of result.rows) {
      await sql`UPDATE outbox_events SET attempt_count=attempt_count+1, next_attempt_at=now()+interval '5 minutes' WHERE id=${row.id}`.execute(
        trx,
      );
    }
    return result.rows;
  });
  let published = 0;
  let failed = 0;
  for (const event of selected) {
    try {
      await sink(event);
      await sql`UPDATE outbox_events SET published_at=now(), next_attempt_at=NULL, last_error=NULL WHERE id=${event.id} AND published_at IS NULL`.execute(
        db,
      );
      published += 1;
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1000) : 'Unknown dispatch failure';
      await sql`
        UPDATE outbox_events SET last_error=${message},
          next_attempt_at=now() + (LEAST(3600, power(2, LEAST(attempt_count, 11))) * interval '1 second')
        WHERE id=${event.id} AND published_at IS NULL
      `.execute(db);
      failed += 1;
    }
  }
  return { published, failed };
}

const dispatcherLogger = {
  info: (details: unknown, message: string) => logger.info(details, message),
  error: (details: { err: unknown }, message: string) => logger.error(details, message),
};

const processSignalSource: DispatcherSignalSource = {
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

function createDefaultDispatcherRuntime(): DispatcherLifecycleOptions {
  const config = loadOutboxDispatcherConfig();
  if (config.appEnv === 'production')
    throw new Error('Production outbox sink is CONFIG/TBD and is not activated by F0-A');
  const pool = createPool(config.databaseUrl, { max: config.databasePoolMax });
  const db = createDatabase(pool);
  const sink: EventSink = (event) => {
    logger.info(
      {
        outbox_event_id: event.id,
        company_id: event.company_id,
        event_type: event.event_type,
        attempt_count: event.attempt_count,
      },
      'development outbox event',
    );
    return Promise.resolve();
  };
  return {
    database: db,
    healthServer: createDispatcherHealthServer({
      pool,
      port: config.healthPort,
      verifyMigrations: createMigrationVerifier(),
    }),
    intervalMs: config.pollIntervalMs,
    logger: dispatcherLogger,
    dispatch: () => dispatchOnce(db, sink),
  };
}

export async function startOutboxDispatcherProcess(
  runtimeFactory: () => DispatcherLifecycleOptions = createDefaultDispatcherRuntime,
  signalSource: DispatcherSignalSource = processSignalSource,
): Promise<DispatcherLifecycle> {
  let lifecycle: DispatcherLifecycle | undefined;
  let disposeSignals: () => void = () => undefined;
  try {
    lifecycle = createDispatcherLifecycle(runtimeFactory());
    disposeSignals = installDispatcherSignalHandlers(lifecycle, signalSource, (error) => {
      logger.error({ err: error }, 'outbox dispatcher shutdown failed');
      process.exitCode = 1;
    });
    await lifecycle.start();
    return lifecycle;
  } catch (error) {
    disposeSignals();
    if (lifecycle) {
      try {
        await lifecycle.shutdown();
      } catch (cleanupError) {
        logger.error({ err: cleanupError }, 'outbox dispatcher startup cleanup failed');
      }
    }
    throw error;
  }
}

if (process.env.NODE_ENV !== 'test') {
  void startOutboxDispatcherProcess().catch((error: unknown) => {
    logger.error({ err: error }, 'outbox dispatcher startup failed');
    process.exitCode = 1;
  });
}
