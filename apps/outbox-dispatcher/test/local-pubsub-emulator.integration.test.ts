import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createConfiguredEventSink } from '../src/pubsub-event-sink.js';
import { initializeLocalPubSubTopic } from '../src/local-pubsub-topic.js';

const emulatorTest = process.env.PUBSUB_EMULATOR_HOST ? it : it.skip;

describe('ZERO-COST-2 official Pub/Sub emulator integration', () => {
  emulatorTest('initializes twice and acknowledges a canonical outbox publish', async () => {
    const environment = {
      ...process.env,
      APP_ENV: 'development',
      PUBSUB_PROJECT_ID: 'tbpsr-local',
      OUTBOX_PUBSUB_TOPIC: 'projects/tbpsr-local/topics/tbpsr-local-domain-events',
    };
    await initializeLocalPubSubTopic(environment);
    await initializeLocalPubSubTopic(environment);
    const runtime = createConfiguredEventSink(
      { mode: 'PUBSUB', topic: environment.OUTBOX_PUBSUB_TOPIC },
      { logger: { info: () => undefined } },
    );
    try {
      await expect(
        runtime.sink({
          id: randomUUID(),
          company_id: randomUUID(),
          event_type: 'security.test',
          payload_json: { source: 'local-emulator' },
          attempt_count: 0,
        }),
      ).resolves.toBeUndefined();
    } finally {
      await runtime.close();
    }
  });
});
