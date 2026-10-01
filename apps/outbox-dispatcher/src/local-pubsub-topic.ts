import { PubSub } from '@google-cloud/pubsub';

const localProjectId = 'tbpsr-local';
const localTopic = 'projects/tbpsr-local/topics/tbpsr-local-domain-events';

interface LocalTopicClient {
  createTopic(name: string): Promise<unknown>;
  close(): Promise<void>;
}

export function validateLocalTopicEnvironment(environment: NodeJS.ProcessEnv): void {
  if (
    environment.APP_ENV !== 'development' ||
    !/^(?:pubsub-emulator|localhost|127\.0\.0\.1):[1-9][0-9]{0,4}$/.test(
      environment.PUBSUB_EMULATOR_HOST ?? '',
    ) ||
    environment.PUBSUB_PROJECT_ID !== localProjectId ||
    environment.OUTBOX_PUBSUB_TOPIC !== localTopic ||
    environment.GOOGLE_APPLICATION_CREDENTIALS
  ) {
    throw new Error('LOCAL_PUBSUB_CONFIGURATION_INVALID');
  }
}

function alreadyExists(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 6;
}

export async function initializeLocalPubSubTopic(
  environment: NodeJS.ProcessEnv,
  createClient: (projectId: string) => LocalTopicClient = (projectId) => new PubSub({ projectId }),
): Promise<void> {
  validateLocalTopicEnvironment(environment);
  const client = createClient(localProjectId);
  try {
    try {
      await client.createTopic(localTopic);
    } catch (error) {
      if (!alreadyExists(error)) {
        throw new Error('LOCAL_PUBSUB_TOPIC_INIT_FAILED', { cause: error });
      }
    }
  } finally {
    await client.close();
  }
}
