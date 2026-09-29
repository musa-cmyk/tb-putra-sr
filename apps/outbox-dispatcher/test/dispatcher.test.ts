import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dispatchOnce } from '../src/main.js';
import { createPubSubEventSink, type PubSubMessage } from '../src/pubsub-event-sink.js';

describe('F0-A transactional outbox dispatcher', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    await sql`INSERT INTO companies(id, code, name) VALUES (${TEST_IDS.company}, 'OUTBOX', 'Outbox Tenant')`.execute(
      db,
    );
  }, 60_000);

  afterAll(async () => close());

  it('publishes a pending event once', async () => {
    const eventId = randomUUID();
    await sql`
      INSERT INTO outbox_events(id, company_id, occurred_at, aggregate_type, aggregate_id, event_type, payload_json)
      VALUES (${eventId}, ${TEST_IDS.company}, now(), 'user_session', ${randomUUID()}, 'security.test', '{}'::jsonb)
    `.execute(db);
    const publishMessage = vi.fn<(message: PubSubMessage) => Promise<string>>();
    publishMessage.mockResolvedValue('acknowledged-message-id');
    const sink = createPubSubEventSink({ publishMessage });
    expect(await dispatchOnce(db, sink)).toEqual({ published: 1, failed: 0 });
    expect(await dispatchOnce(db, sink)).toEqual({ published: 0, failed: 0 });
    expect(publishMessage).toHaveBeenCalledTimes(1);
    const row = await sql<{ published_at: Date | null; attempt_count: number }>`
      SELECT published_at, attempt_count FROM outbox_events WHERE id=${eventId}
    `.execute(db);
    expect(row.rows[0]?.published_at).toBeInstanceOf(Date);
    expect(row.rows[0]?.attempt_count).toBe(1);
  });

  it('records a bounded error and schedules a retry', async () => {
    const eventId = randomUUID();
    await sql`
      INSERT INTO outbox_events(id, company_id, occurred_at, aggregate_type, aggregate_id, event_type, payload_json)
      VALUES (${eventId}, ${TEST_IDS.company}, now(), 'user_session', ${randomUUID()}, 'security.failure',
        ${JSON.stringify({ event_id: eventId })}::jsonb)
    `.execute(db);
    const publishMessage = vi.fn<(message: PubSubMessage) => Promise<string>>();
    publishMessage.mockRejectedValue(new Error('provider credential token and payload'));
    const sink = createPubSubEventSink({ publishMessage });
    expect(await dispatchOnce(db, sink)).toEqual({ published: 0, failed: 1 });
    const row = await sql<{
      published_at: Date | null;
      attempt_count: number;
      last_error: string;
      delayed: boolean;
    }>`
      SELECT published_at, attempt_count, last_error, next_attempt_at>now() AS delayed
      FROM outbox_events WHERE id=${eventId}
    `.execute(db);
    expect(row.rows[0]).toMatchObject({
      published_at: null,
      attempt_count: 1,
      last_error: 'PUBSUB_PUBLISH_FAILED',
      delayed: true,
    });
    await sql`UPDATE outbox_events SET next_attempt_at=now() WHERE id=${eventId}`.execute(db);
    const delivered: string[] = [];
    const successSink = createPubSubEventSink({
      publishMessage: vi.fn(async (message) => {
        delivered.push(message.attributes.outbox_event_id ?? '');
        return 'acknowledged-retry-message-id';
      }),
    });
    expect(await dispatchOnce(db, successSink)).toEqual({ published: 1, failed: 0 });
    expect(delivered).toEqual([eventId]);
  });
});
