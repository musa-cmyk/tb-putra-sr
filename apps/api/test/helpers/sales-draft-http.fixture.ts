import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import cookie from '@fastify/cookie';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { OrganizationContextModule } from '../../src/modules/organization-context/organization-context.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { SalesDraftController } from '../../src/modules/sales/sales-draft.controller.js';
import { SalesReadController } from '../../src/modules/sales/sales-read.controller.js';
import { SalesDraftWriteService } from '../../src/modules/sales/sales-draft-write.service.js';
import { SalesReadService } from '../../src/modules/sales/sales-read.service.js';
import type { salesDraftFixture } from './sales-draft.fixture.js';
import { SalesPosLookupService } from '../../src/modules/sales/sales-pos-lookup.service.js';
import { SalesPosLookupController } from '../../src/modules/sales/sales-pos-lookup.controller.js';
import { ReferenceMasterModule } from '../../src/modules/reference-master/reference-master.module.js';
import { PricingModule } from '../../src/modules/pricing/pricing.module.js';
import { InventoryModule } from '../../src/modules/inventory/inventory.module.js';

export async function salesDraftHttp(f: Awaited<ReturnType<typeof salesDraftFixture>>) {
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
      ReferenceMasterModule,
      PricingModule,
      InventoryModule,
    ],
    controllers: [SalesDraftController, SalesReadController, SalesPosLookupController],
    providers: [
      { provide: SalesDraftWriteService, useValue: f.writer },
      { provide: SalesReadService, useValue: f.reader },
      {
        provide: SalesPosLookupService,
        useValue: new SalesPosLookupService(f.db, f.writer.access, f.runtime, f.writer.pricing),
      },
      { provide: APP_GUARD, useExisting: AuthenticationGuard },
      { provide: APP_GUARD, useExisting: AuthorizationGuard },
    ],
  })(Application);
  const app = await NestFactory.create<NestFastifyApplication>(
    Application,
    new FastifyAdapter({ genReqId: () => randomUUID(), trustProxy: f.config.trustedProxyCidrs }),
    { logger: false, abortOnError: false },
  );
  await app.register(cookie);
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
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
  const headers = {
    authorization: 'Bearer ' + token,
    'x-company-id': f.company,
    'x-branch-id': f.branch,
    'x-warehouse-id': f.warehouse,
    'x-counter-id': f.counter,
  };
  return { app, headers, token };
}
