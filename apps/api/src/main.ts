import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { loadApiConfig } from '@tbpsr/config';
import { logger } from '@tbpsr/observability';
import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { RequestContextInterceptor } from './common/request-context.interceptor.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function bootstrap(): Promise<NestFastifyApplication> {
  const config = loadApiConfig();
  const adapter = new FastifyAdapter({
    trustProxy: config.trustedProxyCidrs,
    genReqId: (request: IncomingMessage) => {
      const supplied = request.headers['x-request-id'];
      return typeof supplied === 'string' && uuidPattern.test(supplied) ? supplied : randomUUID();
    },
    logger: false,
  });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  });
  // Intake sumber menerima bytes; parsing JSON sumber hanya sesudah scan CLEAN.
  adapter.getInstance().addContentTypeParser(
    'application/octet-stream',
    {
      parseAs: 'buffer',
      bodyLimit: 1_048_576,
    },
    (_request, body, done) => done(null, body),
  );
  adapter.getInstance().addHook('onRequest', (request, reply, done) => {
    if (
      /^\/api\/v1\/(migration-batches|attachments|report-jobs|reports\/catalog)(?:[/?]|$)/.test(
        request.url,
      )
    ) {
      reply.header('Cache-Control', 'private, no-store');
    }
    done();
  });
  await app.register(cookie);
  await app.register(cors, {
    credentials: true,
    origin: (origin, callback) => {
      if (!origin || config.allowedOrigins.includes(origin)) callback(null, true);
      else callback(new Error('Origin not allowed'), false);
    },
  });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
  });
  await app.register(rateLimit, { global: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new RequestContextInterceptor());
  app.enableShutdownHooks();
  return app;
}

if (process.env.NODE_ENV !== 'test') {
  void bootstrap().then(async (app) => {
    const config = loadApiConfig();
    await app.listen(config.apiPort, '0.0.0.0');
    logger.info({ port: config.apiPort }, 'API listening');
  });
}
