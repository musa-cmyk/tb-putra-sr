import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrap } from '../../src/main.js';
import { AuthController } from '../../src/modules/authentication/auth.controller.js';
import { HostnameController } from '../../src/modules/hostname-resolution/hostname.controller.js';
import { IamController } from '../../src/modules/identity-access/iam.controller.js';
import {
  ApprovalPoliciesController,
  RolesController,
  UsersController,
} from '../../src/modules/identity-access/master-admin.controller.js';
import { MeController } from '../../src/modules/organization-context/me.controller.js';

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

  it('registers every OpenAPI F0-A method/path on the Fastify runtime', () => {
    const fastify = app.getHttpAdapter().getInstance();
    const routes: Array<[string, string]> = [
      ['POST', '/api/v1/auth/login'],
      ['POST', '/api/v1/auth/refresh'],
      ['POST', '/api/v1/auth/logout'],
      ['POST', '/api/v1/auth/mfa/verify'],
      ['GET', '/api/v1/me'],
      ['GET', '/api/v1/me/contexts'],
      ['POST', '/api/v1/me/context'],
      ['POST', '/api/v1/me/mfa/totp/enroll'],
      ['POST', '/api/v1/me/mfa/totp/confirm'],
      ['POST', '/api/v1/me/mfa/recovery-codes/rotate'],
      ['POST', '/api/v1/me/mfa/:factorId/deactivate'],
      ['GET', '/api/v1/me/sessions'],
      ['POST', '/api/v1/me/sessions/:sessionId/revoke'],
      ['GET', '/api/v1/permissions'],
      ['GET', '/api/v1/users/:userId/roles'],
      ['POST', '/api/v1/users/:userId/roles'],
      ['DELETE', '/api/v1/users/:userId/roles/:roleId'],
      ['GET', '/api/v1/users/:userId/scopes'],
      ['POST', '/api/v1/users/:userId/scopes'],
      ['DELETE', '/api/v1/users/:userId/scopes/:scopeKey'],
      ['PUT', '/api/v1/roles/:roleId/permissions'],
      ['POST', '/api/v1/users/:userId/sessions/revoke'],
      ['GET', '/api/v1/users'],
      ['POST', '/api/v1/users'],
      ['GET', '/api/v1/users/:id'],
      ['PATCH', '/api/v1/users/:id'],
      ['POST', '/api/v1/users/:id/deactivate'],
      ['GET', '/api/v1/roles'],
      ['POST', '/api/v1/roles'],
      ['GET', '/api/v1/roles/:id'],
      ['PATCH', '/api/v1/roles/:id'],
      ['POST', '/api/v1/roles/:id/deactivate'],
      ['GET', '/api/v1/approval-policies'],
      ['POST', '/api/v1/approval-policies'],
      ['GET', '/api/v1/approval-policies/:id'],
      ['PATCH', '/api/v1/approval-policies/:id'],
      ['POST', '/api/v1/approval-policies/:id/deactivate'],
      ['GET', '/api/v1/approval-policies/:policyId/steps'],
      ['POST', '/api/v1/approval-policies/:policyId/steps'],
      ['PATCH', '/api/v1/approval-policies/:policyId/steps/:stepId'],
      ['POST', '/api/v1/approval-policies/:policyId/steps/:stepId/deactivate'],
      ['GET', '/api/v1/publication/hostnames'],
      ['POST', '/api/v1/publication/hostnames'],
      ['POST', '/api/v1/publication/hostnames/:hostnameId/verify'],
      ['POST', '/api/v1/publication/hostnames/:hostnameId/revoke'],
      ['GET', '/api/v1/audit-logs'],
      ['GET', '/health/live'],
      ['GET', '/health/ready'],
    ];
    for (const [method, url] of routes) {
      expect(fastify.hasRoute({ method, url }), `${method} ${url}`).toBe(true);
    }
  });

  it('pins non-create POST/PUT commands to their OpenAPI 200 status', () => {
    const operations: Array<[object, string]> = [
      [AuthController.prototype, 'refresh'],
      [MeController.prototype, 'selectContext'],
      [MeController.prototype, 'enrollTotp'],
      [MeController.prototype, 'confirmTotp'],
      [MeController.prototype, 'rotateRecoveryCodes'],
      [MeController.prototype, 'deactivateMfa'],
      [MeController.prototype, 'revokeSession'],
      [IamController.prototype, 'assignRole'],
      [IamController.prototype, 'revokeRole'],
      [IamController.prototype, 'assignScope'],
      [IamController.prototype, 'revokeScope'],
      [IamController.prototype, 'replacePermissions'],
      [IamController.prototype, 'revokeSessions'],
      [UsersController.prototype, 'deactivate'],
      [RolesController.prototype, 'deactivate'],
      [ApprovalPoliciesController.prototype, 'deactivate'],
      [ApprovalPoliciesController.prototype, 'deactivateStep'],
      [HostnameController.prototype, 'verify'],
      [HostnameController.prototype, 'revoke'],
    ];
    for (const [prototype, method] of operations) {
      const handler = (prototype as Record<string, unknown>)[method];
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler as object), method).toBe(200);
    }
  });

  it('returns a non-enumerating 404 for routes outside F0-A', async () => {
    const response = await request(app.getHttpServer()).get('/api/v1/products').expect(404);
    expect(response.body).toMatchObject({
      error: { code: 'RESOURCE_NOT_FOUND', message: 'Resource not found' },
    });
    expect(JSON.stringify(response.body)).not.toContain('Cannot GET');
  });
});
