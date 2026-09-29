import { PubSub } from '@google-cloud/pubsub';
import type { OutboxDispatcherConfig } from '@tbpsr/config';
import type { EventSink, PendingEvent } from './main.js';

export interface PubSubMessage {
  data: Buffer;
  attributes: Record<string, string>;
}

export interface PubSubTopicPublisher {
  publishMessage(message: PubSubMessage): Promise<string>;
}

export interface PubSubClient {
  topic(name: string): PubSubTopicPublisher;
  close(): Promise<void>;
}

export interface EventSinkRuntime {
  sink: EventSink;
  close(): Promise<void>;
}

interface SinkLogger {
  info(details: unknown, message: string): void;
}

interface EventSinkDependencies {
  logger: SinkLogger;
  createPubSubClient?: () => PubSubClient;
}

export interface PubSubOutboxEnvelope {
  outbox_event_id: string;
  company_id: string;
  event_type: string;
  payload_json: PendingEvent['payload_json'];
}

export function createPubSubOutboxEnvelope(event: PendingEvent): PubSubOutboxEnvelope {
  return {
    outbox_event_id: event.id,
    company_id: event.company_id,
    event_type: event.event_type,
    payload_json: event.payload_json,
  };
}

export function createPubSubEventSink(publisher: PubSubTopicPublisher): EventSink {
  return async (event) => {
    const envelope = createPubSubOutboxEnvelope(event);
    try {
      await publisher.publishMessage({
        data: Buffer.from(JSON.stringify(envelope), 'utf8'),
        attributes: {
          outbox_event_id: event.id,
          company_id: event.company_id,
          event_type: event.event_type,
        },
      });
    } catch {
      throw new Error('PUBSUB_PUBLISH_FAILED');
    }
  };
}

export function createConfiguredEventSink(
  config: OutboxDispatcherConfig['sink'],
  dependencies: EventSinkDependencies,
): EventSinkRuntime {
  if (config.mode === 'LOG') {
    return {
      sink: (event) => {
        dependencies.logger.info(
          {
            outbox_event_id: event.id,
            company_id: event.company_id,
            event_type: event.event_type,
            attempt_count: event.attempt_count,
          },
          'development outbox event',
        );
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    };
  }

  const client = dependencies.createPubSubClient?.() ?? new PubSub();
  const sink = createPubSubEventSink(client.topic(config.topic));
  let closePromise: Promise<void> | undefined;
  return {
    sink,
    close: () => {
      closePromise ??= client.close().catch(() => {
        throw new Error('PUBSUB_CLOSE_FAILED');
      });
      return closePromise;
    },
  };
}
