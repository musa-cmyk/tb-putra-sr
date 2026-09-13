import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from '../../src/main.js';

describe('F0-A HTTP transport contract', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    Object.assign(process.env, {
      NODE_ENV: 'test',
      APP_ENV: 'test',
      DATABASE_URL: 'postgresql://test:test@127.0.0.1:65432/test',
      API_ALLOWED_ORIGINS: 'https://ops.test',
      TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
      JWT_ISSUER: 'https://api.test',
      JWT_AUDIENCE: 'tbpsr-test',
      JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      TOKEN_HMAC_KEY_ID: 'test',
      TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
      ENCRYPTION_KEY_ID: 'test',
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
      PASSWORD_PEPPER_ID: 'test',
      PASSWORD_PEPPER: 'test-pepper-long-enough-for-http',
    });
    app = await bootstrap();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 30_000);

  afterAll(async () => app.close());

  it('serves liveness outside /api/v1 with security headers', async () => {
    const response = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(response.headers).toHaveProperty('x-content-type-options', 'nosniff');
    await request(app.getHttpServer()).get('/api/v1/health/live').expect(404);
  });

  it('returns the stable error envelope and preserves valid request correlation IDs', async () => {
    const requestId = randomUUID();
    const response = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('X-Request-Id', requestId)
      .expect(401);
    expect(response.body).toMatchObject({
      error: { code: 'AUTHENTICATION_REQUIRED', retryable: false },
      meta: { request_id: requestId },
    });
    expect(response.headers['x-request-id']).toBe(requestId);
  });

  it('returns a non-enumerating 404 for routes outside F0-A', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/products').expect(404);
    expect(response.body).toMatchObject({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'Resource not found' },
    });
    expect(JSON.stringify(response.body)).not.toContain('Cannot GET');
  });
});
