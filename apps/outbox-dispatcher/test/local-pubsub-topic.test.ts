import { PubSub } from '@google-cloud/pubsub';
import { describe, expect, it, vi } from 'vitest';
import {
  initializeLocalPubSubTopic,
  validateLocalTopicEnvironment,
} from '../src/local-pubsub-topic.js';

const localEnvironment = {
  APP_ENV: 'development',
  PUBSUB_EMULATOR_HOST: 'pubsub-emulator:8085',
  PUBSUB_PROJECT_ID: 'tbpsr-local',
  OUTBOX_PUBSUB_TOPIC: 'projects/tbpsr-local/topics/tbpsr-local-domain-events',
} satisfies NodeJS.ProcessEnv;

describe('ZERO-COST-2 local Pub/Sub topic initializer', () => {
  it('selects the official SDK emulator mode with a synthetic project and no ADC', async () => {
    vi.stubEnv('PUBSUB_EMULATOR_HOST', '127.0.0.1:8085');
    vi.stubEnv('PUBSUB_PROJECT_ID', 'tbpsr-local');
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', undefined);
    const client = new PubSub();
    try {
      expect(client.isEmulator).toBe(true);
      expect(client.projectId).toBe('tbpsr-local');
    } finally {
      await client.close();
      vi.unstubAllEnvs();
    }
  });

  it('creates the exact synthetic topic and accepts an idempotent already-exists replay', async () => {
    const createTopic = vi.fn<(name: string) => Promise<unknown>>();
    createTopic.mockResolvedValueOnce({});
    createTopic.mockRejectedValueOnce({ code: 6 });
    const close = vi.fn(() => Promise.resolve());
    const createClient = vi.fn(() => ({ createTopic, close }));

    await initializeLocalPubSubTopic(localEnvironment, createClient);
    await initializeLocalPubSubTopic(localEnvironment, createClient);

    expect(createClient).toHaveBeenCalledTimes(2);
    expect(createClient).toHaveBeenCalledWith('tbpsr-local');
    expect(createTopic).toHaveBeenCalledTimes(2);
    expect(createTopic).toHaveBeenCalledWith(localEnvironment.OUTBOX_PUBSUB_TOPIC);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('rejects non-local environment, wrong topic, and credential input before client creation', async () => {
    const createClient = vi.fn();
    for (const environment of [
      { ...localEnvironment, APP_ENV: 'staging' },
      { ...localEnvironment, PUBSUB_EMULATOR_HOST: undefined },
      { ...localEnvironment, PUBSUB_EMULATOR_HOST: 'pubsub.googleapis.com:443' },
      { ...localEnvironment, PUBSUB_PROJECT_ID: 'real-project' },
      { ...localEnvironment, OUTBOX_PUBSUB_TOPIC: 'projects/real-project/topics/events' },
      { ...localEnvironment, GOOGLE_APPLICATION_CREDENTIALS: '/secret/key.json' },
    ]) {
      expect(() => validateLocalTopicEnvironment(environment)).toThrow(
        'LOCAL_PUBSUB_CONFIGURATION_INVALID',
      );
      await expect(initializeLocalPubSubTopic(environment, createClient)).rejects.toThrow(
        'LOCAL_PUBSUB_CONFIGURATION_INVALID',
      );
    }
    expect(createClient).not.toHaveBeenCalled();
  });

  it('fails closed and closes the client on a non-idempotent creation failure', async () => {
    const createTopic = vi.fn(() => Promise.reject(new Error('provider-secret')));
    const close = vi.fn(() => Promise.resolve());
    await expect(
      initializeLocalPubSubTopic(localEnvironment, () => ({ createTopic, close })),
    ).rejects.toThrow('LOCAL_PUBSUB_TOPIC_INIT_FAILED');
    expect(close).toHaveBeenCalledOnce();
  });
});
