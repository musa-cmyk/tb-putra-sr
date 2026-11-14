import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { activateSalesLive } from '../helpers/sales-live.fixture.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { OrganizationContextModule } from '../../src/modules/organization-context/organization-context.module.js';
import { PaymentsModule } from '../../src/modules/payments/payments.module.js';
import { PaymentConfigurationModule } from '../../src/modules/payments/payment-configuration.module.js';
import { CashSessionsModule } from '../../src/modules/cash-sessions/cash-sessions.module.js';

// SIP-06a: the real payment/cash modules boot with their DI graph, and cash writers answer
// DEPENDENCY_UNAVAILABLE from the sales runtime gate until the sales activation is approved.
describe.skipIf(process.env.RUN_POSTGRES_INTEGRATION !== 'true')(
  'SIP-06a modul pembayaran dan kas mengikuti aktivasi penjualan',
  () => {
    let pg: Awaited<ReturnType<typeof pricingPostgres>>,
      f: Awaited<ReturnType<typeof pricingFixture>>,
      app: NestFastifyApplication,
      headers: Record<string, string>;
    const gateMessage = 'Penjualan usaha belum diaktifkan untuk perusahaan ini.';
    const call = (method: 'GET' | 'POST', url: string) =>
      app.inject({
        method,
        url,
        headers: { ...headers, 'idempotency-key': randomUUID() },
        ...(method === 'POST' ? { payload: {} } : {}),
      });

    beforeAll(async () => {
      pg = await pricingPostgres();
      f = await pricingFixture(pg.database);
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
        WHERE code IN ('cash.session.open','cash.session.read','payment.receipt.create','payment.receipt.read','payment.receipt.post')
        ON CONFLICT DO NOTHING`.execute(f.db);
      class Infra {}
      Global()(Infra);
      Module({
        providers: [
          { provide: DATABASE, useValue: f.db },
          { provide: SERVER_CONFIG, useValue: f.config },
        ],
        exports: [DATABASE, SERVER_CONFIG],
      })(Infra);
      class Application {}
      Module({
        imports: [
          Infra,
          IdentityAccessModule,
          OrganizationContextModule,
          PaymentConfigurationModule,
          PaymentsModule,
          CashSessionsModule,
        ],
        providers: [
          { provide: APP_GUARD, useExisting: AuthenticationGuard },
          { provide: APP_GUARD, useExisting: AuthorizationGuard },
        ],
      })(Application);
      app = await NestFactory.create<NestFastifyApplication>(
        Application,
        new FastifyAdapter({
          genReqId: () => randomUUID(),
          trustProxy: f.config.trustedProxyCidrs,
        }),
        { logger: false, abortOnError: false },
      );
      await app.register(cookie);
      app.setGlobalPrefix('api/v1');
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const token = signAccessToken(
        {
          iss: f.config.jwt.issuer,
          aud: f.config.jwt.audience,
          sub: f.actor.userId,
          company_id: f.company,
          session_id: f.actor.sessionId,
          security_epoch: f.actor.securityEpoch,
        },
        f.config.jwt.privateKeyPem,
        f.config.jwt.accessTtlSeconds,
      ).token;
      headers = { authorization: 'Bearer ' + token, 'x-company-id': f.company };
    }, 60000);
    afterAll(async () => {
      await app?.close();
      await pg?.close();
    });

    it('00 izin pembayaran ada di katalog resmi', async () => {
      const codes = (
        await sql<{
          code: string;
        }>`SELECT code FROM permissions WHERE code IN ('payment.receipt.read','payment.receipt.create','payment.receipt.post','master.bank.read','master.payment_method.read','cash.session.open','cash.session.read') ORDER BY code`.execute(
          f.db,
        )
      ).rows.map((r) => r.code);
      expect(codes).toHaveLength(7);
    });

    it('01 sebelum aktivasi: buka kas dan buat struk ditolak oleh gerbang penjualan', async () => {
      for (const url of ['/api/v1/cash-sessions', '/api/v1/payment-receipts']) {
        const response = await call('POST', url);
        expect(response.statusCode).toBe(409);
        expect(response.json()).toMatchObject({
          error: { code: 'DEPENDENCY_UNAVAILABLE', message: gateMessage },
        });
      }
    });

    it('02 baca daftar kas tetap tersedia tanpa membuka penulis', async () => {
      const response = await call('GET', '/api/v1/cash-sessions');
      expect(response.json()).not.toMatchObject({ error: { message: gateMessage } });
    });

    it('03 setelah aktivasi disetujui: gerbang terbuka, layanan memeriksa permintaan sendiri', async () => {
      await activateSalesLive(f);
      for (const url of ['/api/v1/cash-sessions', '/api/v1/payment-receipts']) {
        const response = await call('POST', url);
        expect(response.json()).not.toMatchObject({ error: { message: gateMessage } });
        expect(response.statusCode).toBeGreaterThanOrEqual(400);
      }
    }, 30000);
  },
);
