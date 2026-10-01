import { initializeLocalPubSubTopic } from './local-pubsub-topic.js';

void initializeLocalPubSubTopic(process.env).catch(() => {
  console.error('Local Pub/Sub topic initialization failed');
  process.exitCode = 1;
});
