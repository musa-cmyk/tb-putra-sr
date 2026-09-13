import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';

export interface RequestContext {
  requestId: string;
  companyId?: string;
  userId?: string;
  sessionId?: string;
}

const requestContext = new AsyncLocalStorage<RequestContext>();

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: process.env.SERVICE_NAME ?? 'tbpsr' },
  redact: {
    paths: [
      'password',
      '*.password',
      'access_token',
      '*.access_token',
      'refresh_token',
      '*.refresh_token',
      'challenge_token',
      '*.challenge_token',
      'code',
      '*.code',
      'secret',
      '*.secret',
      'authorization',
      '*.authorization',
      'cookie',
      '*.cookie',
    ],
    censor: '[REDACTED]',
  },
  mixin: () => requestContext.getStore() ?? {},
});

export function withRequestContext<T>(context: RequestContext, callback: () => T): T {
  return requestContext.run(context, callback);
}

export function currentRequestContext(): RequestContext | undefined {
  return requestContext.getStore();
}
