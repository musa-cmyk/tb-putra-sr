import 'reflect-metadata';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { loadApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { signAccessToken } from '@tbpsr/security';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  BrandsController,
  CategoriesController,
  UnitsController,
} from '../../src/modules/reference-master/reference-master.controller.js';
import { ReferenceMasterModule } from '../../src/modules/reference-master/reference-master.module.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';

const companyId = randomUUID();
const otherCompanyId = randomUUID();
const userId = randomUUID();
const otherUserId = randomUUID();
const roleId = randomUUID();
const sessionId = randomUUID();
const references = [
  { path: 'categories', kind: 'category', controller: CategoriesController },
  { path: 'brands', kind: 'brand', controller: BrandsController },
  { path: 'units', kind: 'unit', controller: UnitsController },
] as const;

describe('F1-A AC-MST-01-01 through 06 Reference Master HTTP dependency injection', () => {
  let app: NestFastifyApplication;
  let db: Database;
  let close: () => Promise<void>;
  let token: string;
  let list: ReturnType<typeof vi.spyOn<ReferenceMasterService, 'list'>>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const config = loadApiConfig({
      NODE_ENV: 'test',
      APP_ENV: 'test',
      DATABASE_URL: 'postgresql://test:test@localhost/test',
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

    // Replace only infrastructure; Nest resolves the production module, controllers and guards.
    class TestInfrastructureModule {}
    Global()(TestInfrastructureModule);
    Module({
      providers: [
        { provide: DATABASE, useValue: db },
        { provide: SERVER_CONFIG, useValue: config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(TestInfrastructureModule);

    class TestApplicationModule {}
    Module({
      imports: [TestInfrastructureModule, IdentityAccessModule, ReferenceMasterModule],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(TestApplicationModule);

    await sql`INSERT INTO companies(id,code,name) VALUES
      (${companyId},'REF-HTTP','Reference HTTP'),(${otherCompanyId},'OTHER-HTTP','Other HTTP')`.execute(
      db,
    );
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${userId},${companyId},'reference-http-admin','ACTIVE',true,${userId}),
        (${otherUserId},${otherCompanyId},'other-admin','ACTIVE',true,${otherUserId})`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},'REFERENCE_HTTP_ADMIN','Reference HTTP Admin',${userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${userId},${roleId},now(),${userId})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${roleId},id,'ALLOW',${userId} FROM permissions
      WHERE code IN ('master.category.read','master.brand.read','master.unit.read')`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${userId},'COMPANY',${companyId},'ALLOW',${userId})`.execute(db);
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,
      idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
      VALUES (${sessionId},${companyId},${userId},'OPERATIONS_WEB',now(),now(),
        now()+interval '1 hour',now()+interval '1 day',${'0'.repeat(64)},${userId})`.execute(db);
    for (const { path } of references) {
      const unitColumns = path === 'units' ? sql`,dimension,decimal_scale` : sql``;
      const unitValues = path === 'units' ? sql`,'COUNT',0` : sql``;
      await sql`INSERT INTO ${sql.table(path)}(id,company_id,code,name,created_by${unitColumns}) VALUES
        (${randomUUID()},${companyId},'VISIBLE','Visible reference',${userId}${unitValues}),
        (${randomUUID()},${otherCompanyId},'OTHER','Other company reference',${otherUserId}${unitValues})`.execute(
        db,
      );
    }
    token = signAccessToken(
      {
        iss: config.jwt.issuer,
        aud: config.jwt.audience,
        sub: userId,
        company_id: companyId,
        session_id: sessionId,
        security_epoch: 1,
      },
      config.jwt.privateKeyPem,
      config.jwt.accessTtlSeconds,
    ).token;
    app = await NestFactory.create<NestFastifyApplication>(
      TestApplicationModule,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    list = vi.spyOn(app.get(ReferenceMasterService), 'list');
  }, 60_000);

  beforeEach(() => {
    list.mockClear();
  });

  afterAll(async () => {
    list?.mockRestore();
    await app?.close();
    await close?.();
  });

  describe.each(references)('$path', ({ path, kind, controller }) => {
    const url = `/api/v1/master/${path}?page_size=100`;
    const headers = () => ({ authorization: `Bearer ${token}`, 'x-company-id': companyId });

    it('resolves its concrete controller in Nest and reaches the real company-scoped list service', async () => {
      expect(app.get(controller)).toBeInstanceOf(controller);
      const response = await app.inject({ method: 'GET', url, headers: headers() });
      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toMatchObject({
        data: [{ company_id: companyId, code: 'VISIBLE', name: 'Visible reference' }],
        meta: { page_size: 1, next_cursor: null },
      });
      expect(list).toHaveBeenCalledExactlyOnceWith(
        kind,
        companyId,
        expect.objectContaining({ pageSize: 100 }),
      );
    });

    it('requires authentication before reaching the service', async () => {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(401);
      expect(response.json<unknown>()).toMatchObject({
        error: { code: 'AUTHENTICATION_REQUIRED' },
      });
      expect(list).not.toHaveBeenCalled();
    });

    it('rejects a company header outside the authenticated session', async () => {
      const response = await app.inject({
        method: 'GET',
        url,
        headers: { ...headers(), 'x-company-id': otherCompanyId },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json<unknown>()).toMatchObject({ error: { code: 'SCOPE_FORBIDDEN' } });
      expect(list).not.toHaveBeenCalled();
    });

    it('requires effective company scope even with the correct company header', async () => {
      await sql`UPDATE user_scopes SET effect='DENY' WHERE company_id=${companyId} AND user_id=${userId}`.execute(
        db,
      );
      try {
        const response = await app.inject({ method: 'GET', url, headers: headers() });
        expect(response.statusCode).toBe(403);
        expect(response.json<unknown>()).toMatchObject({ error: { code: 'SCOPE_FORBIDDEN' } });
        expect(list).not.toHaveBeenCalled();
      } finally {
        await sql`UPDATE user_scopes SET effect='ALLOW' WHERE company_id=${companyId} AND user_id=${userId}`.execute(
          db,
        );
      }
    });

    it('requires the endpoint read permission', async () => {
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${companyId} AND role_id=${roleId}
        AND permission_id=(SELECT id FROM permissions WHERE code=${`master.${kind}.read`})`.execute(
        db,
      );
      try {
        const response = await app.inject({ method: 'GET', url, headers: headers() });
        expect(response.statusCode).toBe(403);
        expect(response.json<unknown>()).toMatchObject({ error: { code: 'FORBIDDEN' } });
        expect(list).not.toHaveBeenCalled();
      } finally {
        await sql`UPDATE role_permissions SET effect='ALLOW' WHERE company_id=${companyId} AND role_id=${roleId}
          AND permission_id=(SELECT id FROM permissions WHERE code=${`master.${kind}.read`})`.execute(
          db,
        );
      }
    });
  });
});
