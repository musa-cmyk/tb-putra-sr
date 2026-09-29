import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { PendingEvent } from '../src/main.js';
import {
  createConfiguredEventSink,
  createPubSubEventSink,
  type PubSubClient,
  type PubSubMessage,
} from '../src/pubsub-event-sink.js';

function outboxEvent(): PendingEvent {
  return {
    id: randomUUID(),
    company_id: randomUUID(),
    event_type: 'inventory.transfer.dispatched',
    payload_json: {
      transfer_id: randomUUID(),
      quantity: '123456789012345.6789',
    },
    attempt_count: 2,
  };
}

describe('STG-7C durable Pub/Sub outbox sink', () => {
  it('keeps LOG mode available without creating a Pub/Sub client', async () => {
    const event = outboxEvent();
    const info = vi.fn();
    const createPubSubClient = vi.fn<() => PubSubClient>();
    const runtime = createConfiguredEventSink(
      { mode: 'LOG' },
      { logger: { info }, createPubSubClient },
    );

    await runtime.sink(event);

    expect(createPubSubClient).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledExactlyOnceWith(
      {
        outbox_event_id: event.id,
        company_id: event.company_id,
        event_type: event.event_type,
        attempt_count: event.attempt_count,
      },
      'development outbox event',
    );
  });

  it('publishes one stable envelope and routing attributes per sink invocation', async () => {
    const event = outboxEvent();
    const publishMessage = vi.fn<(message: PubSubMessage) => Promise<string>>();
    publishMessage.mockResolvedValue('pubsub-message-id');
    const close = vi.fn(() => Promise.resolve());
    const topic = vi.fn(() => ({ publishMessage }));
    const runtime = createConfiguredEventSink(
      {
        mode: 'PUBSUB',
        topic: 'projects/tbpsr-staging/topics/tbpsr-domain-events',
      },
      {
        logger: { info: vi.fn() },
        createPubSubClient: () => ({ topic, close }),
      },
    );

    await runtime.sink(event);
    await runtime.sink(event);

    expect(topic).toHaveBeenCalledExactlyOnceWith(
      'projects/tbpsr-staging/topics/tbpsr-domain-events',
    );
    expect(publishMessage).toHaveBeenCalledTimes(2);
    const [firstMessage] = publishMessage.mock.calls[0] ?? [];
    const [retryMessage] = publishMessage.mock.calls[1] ?? [];
    expect(firstMessage?.attributes).toEqual({
      outbox_event_id: event.id,
      company_id: event.company_id,
      event_type: event.event_type,
    });
    expect(JSON.parse(firstMessage?.data.toString('utf8') ?? '')).toEqual({
      outbox_event_id: event.id,
      company_id: event.company_id,
      event_type: event.event_type,
      payload_json: event.payload_json,
    });
    expect(retryMessage).toEqual(firstMessage);

    await Promise.all([runtime.close(), runtime.close()]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('fails with a safe category and does not expose provider credentials or payloads', async () => {
    const event = outboxEvent();
    const secret = 'credential-token-from-provider';
    const payload = JSON.stringify(event.payload_json);
    const publishMessage = vi.fn<(message: PubSubMessage) => Promise<string>>();
    publishMessage.mockRejectedValue(new Error(`${secret} ${payload}`));
    const sink = createPubSubEventSink({ publishMessage });

    const failure = await sink(event).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('PUBSUB_PUBLISH_FAILED');
    expect((failure as Error).message).not.toContain(secret);
    expect((failure as Error).message).not.toContain(payload);
  });

  it('sanitizes Pub/Sub client shutdown failures', async () => {
    const close = vi.fn(() => Promise.reject(new Error('credential-token-from-close')));
    const runtime = createConfiguredEventSink(
      {
        mode: 'PUBSUB',
        topic: 'projects/tbpsr-staging/topics/tbpsr-domain-events',
      },
      {
        logger: { info: vi.fn() },
        createPubSubClient: () => ({
          topic: () => ({ publishMessage: vi.fn() }),
          close,
        }),
      },
    );

    await expect(runtime.close()).rejects.toThrow('PUBSUB_CLOSE_FAILED');
    expect(close).toHaveBeenCalledTimes(1);
  });
});
