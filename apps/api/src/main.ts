import { loadApiConfig } from '@tbpsr/config';
import { logger } from '@tbpsr/observability';
import { bootstrap } from './app.factory.js';

export { bootstrap };

if (process.env.NODE_ENV !== 'test') {
  void bootstrap().then(async (app) => {
    const config = loadApiConfig();
    await app.listen(config.apiPort, '0.0.0.0');
    logger.info({ port: config.apiPort }, 'API listening');
  });
}
