import { loadServerConfig } from '@tbpsr/config';
import { createDatabase, createPool, type Database, type JsonValue } from '@tbpsr/database';
import { logger } from '@tbpsr/observability';
import { sql } from 'kysely';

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

if (process.env.NODE_ENV !== 'test') {
  const config = loadServerConfig();
  if (config.appEnv === 'production')
    throw new Error('Production outbox sink is CONFIG/TBD and is not activated by F0-A');
  const pool = createPool(config.databaseUrl);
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
  const interval = Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? '1000');
  const run = async () => {
    try {
      logger.info(await dispatchOnce(db, sink), 'outbox dispatch completed');
    } catch (error) {
      logger.error({ err: error }, 'outbox dispatch failed');
    }
  };
  await run();
  setInterval(() => {
    void run();
  }, interval).unref();
  process.on('SIGTERM', () => {
    void db.destroy();
  });
}
