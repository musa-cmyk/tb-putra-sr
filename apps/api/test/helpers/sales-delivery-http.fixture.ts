import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module, type ModuleMetadata } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { signAccessToken } from '@tbpsr/security';
import type { ActorContext } from '../../src/common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { SalesModule } from '../../src/modules/sales/sales.module.js';
import { SalesDraftRuntime } from '../../src/modules/sales/sales-draft-runtime.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { OrganizationContextModule } from '../../src/modules/organization-context/organization-context.module.js';
import type { salesManualPriceFixture } from './sales-manual-price.fixture.js';
import { InventoryModule } from '../../src/modules/inventory/inventory.module.js';
import { SalesFilesRuntime } from '../../src/modules/sales/sales-files.runtime.js';

export async function salesDeliveryHttp(
  f: Pick<
    Awaited<ReturnType<typeof salesManualPriceFixture>>,
    'db' | 'config' | 'runtime' | 'cashier' | 'branch' | 'warehouse' | 'counter'
  >,
  verifiedRuntime = true,
  fileRuntime?: SalesFilesRuntime,
) {
  class Infra {}
  Global()(Infra);
  Module({
    providers: [
      { provide: DATABASE, useValue: f.db },
      { provide: SERVER_CONFIG, useValue: f.config },
    ],
    exports: [DATABASE, SERVER_CONFIG],
  })(Infra);
  // Gunakan registrasi modul produksi persis; hanya runtime fixture yang diganti.
  const metadata: ModuleMetadata = {
    imports: Reflect.getMetadata(MODULE_METADATA.IMPORTS, SalesModule) as NonNullable<
      ModuleMetadata['imports']
    >,
    controllers: Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SalesModule) as NonNullable<
      ModuleMetadata['controllers']
    >,
    providers: Reflect.getMetadata(MODULE_METADATA.PROVIDERS, SalesModule) as NonNullable<
      ModuleMetadata['providers']
    >,
    exports: Reflect.getMetadata(MODULE_METADATA.EXPORTS, SalesModule) as NonNullable<
      ModuleMetadata['exports']
    >,
  };
  if (verifiedRuntime)
    metadata.providers = metadata.providers!.map((provider) =>
      provider === SalesDraftRuntime
        ? { provide: SalesDraftRuntime, useValue: f.runtime }
        : provider,
    );
  if (fileRuntime)
    metadata.providers = metadata.providers!.map((provider) =>
      typeof provider === 'object' &&
      provider !== null &&
      'provide' in provider &&
      provider.provide === SalesFilesRuntime
        ? { provide: SalesFilesRuntime, useValue: fileRuntime }
        : provider,
    );
  class SyntheticSalesModule {}
  Module(metadata)(SyntheticSalesModule);
  class Application {}
  Module({
    imports: [
      Infra,
      IdentityAccessModule,
      OrganizationContextModule,
      SyntheticSalesModule,
      InventoryModule,
    ],
    providers: [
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
  app
    .getHttpAdapter()
    .getInstance()
    .addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: 1_048_576 },
      (_req: unknown, body: Buffer, done: (error: Error | null, value?: Buffer) => void) =>
        done(null, body),
    );
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const headers = (actor: ActorContext = f.cashier) => ({
    authorization:
      'Bearer ' +
      signAccessToken(
        {
          iss: f.config.jwt.issuer,
          aud: f.config.jwt.audience,
          sub: actor.userId,
          company_id: actor.companyId,
          session_id: actor.sessionId,
          security_epoch: actor.securityEpoch,
        },
        f.config.jwt.privateKeyPem,
        f.config.jwt.accessTtlSeconds,
      ).token,
    'x-company-id': actor.companyId,
    'x-branch-id': f.branch,
    'x-warehouse-id': f.warehouse,
    'x-counter-id': f.counter,
  });
  return { app, headers };
}
