import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import type { ActorContext } from '../common/contracts.js';
import { InfrastructureModule } from '../infrastructure/infrastructure.module.js';
import { DATABASE } from '../infrastructure/tokens.js';
import { AuthService } from '../modules/authentication/auth.service.js';
import { IdentityAccessModule } from '../modules/identity-access/identity-access.module.js';
import { assertLocalApprovalSetup, setupUatApprovalPolicies } from './approval-setup.js';
import { setupUatPurchasingConfig } from './purchasing-config.js';

@Module({ imports: [InfrastructureModule, IdentityAccessModule] })
class LocalApprovalSetupModule {}
let phase = 'configuration';
async function main() {
  const args = process.argv.slice(2);
  if (
    args.length > 1 ||
    (args.length === 1 &&
      !['--inventory', '--purchasing', '--purchasing-config'].includes(args[0]!))
  )
    throw new Error('Unsupported local approval setup arguments');
  const slice = args[0] === '--purchasing' ? 'F4' : args[0] === '--inventory' ? 'F2A' : 'F1A';
  assertLocalApprovalSetup(
    process.env.APP_ENV,
    process.env.DATABASE_URL ?? '',
    process.env.NODE_ENV,
  );
  const input = z
    .object({
      BOOTSTRAP_COMPANY_CODE: z.string().min(1),
      BOOTSTRAP_ADMIN_USERNAME: z.string().min(1),
      BOOTSTRAP_ADMIN_PASSWORD: z.string().min(1),
      UAT_CHECKER_USERNAME: z.string().min(1),
    })
    .parse(process.env);
  const config = loadApiConfig();
  phase = 'Nest initialization';
  const app = await NestFactory.createApplicationContext(LocalApprovalSetupModule, {
    logger: false,
    abortOnError: false,
  });
  let ceremonyActor: ActorContext | undefined;
  try {
    const db = app.get<Database>(DATABASE);
    phase = 'company resolution';
    const companyId = (
      await sql<{
        id: string;
      }>`SELECT id FROM companies WHERE code=${input.BOOTSTRAP_COMPANY_CODE} AND active=true`.execute(
        db,
      )
    ).rows[0]?.id;
    if (!companyId) throw new Error('Active local company is required');
    const auth = app.get(AuthService);
    phase = 'administrative authentication';
    const login = await auth.login(
      companyId,
      randomUUID(),
      'local-uat-approval-setup',
      randomUUID(),
      {
        username: input.BOOTSTRAP_ADMIN_USERNAME,
        password: input.BOOTSTRAP_ADMIN_PASSWORD,
        client_type: 'OPERATIONS_WEB',
        client_name: 'Explicit local UAT approval setup',
      },
    );
    if ('error' in login || login.status !== 200 || typeof login.data.access_token !== 'string')
      throw new Error('Administrative authentication is required');
    ceremonyActor = await auth.validateAccessToken(login.data.access_token, randomUUID());
    phase = 'policy configuration';
    if (args[0] === '--purchasing-config') {
      process.stdout.write(
        `${JSON.stringify(await setupUatPurchasingConfig(db, config, ceremonyActor))}\n`,
      );
    } else
      process.stdout.write(
        `${JSON.stringify(await setupUatApprovalPolicies(db, config, ceremonyActor, input.UAT_CHECKER_USERNAME, undefined, slice))}\n`,
      );
  } finally {
    try {
      // Close only this ceremony's login session, including on configuration failure.
      phase = `${phase}; ceremony session cleanup`;
      if (ceremonyActor)
        await app
          .get(AuthService)
          .logout({ actor: ceremonyActor, idempotencyKey: randomUUID(), requestId: randomUUID() });
    } finally {
      await app.close();
    }
  }
}
main().catch((error: unknown) => {
  // Only fixed configuration/authority messages are safe to expose. Database
  // errors and validation payloads can contain credentials or raw SQL.
  const safeReasons = [
    'Current administrative identity, session, permission and company scope are required',
    'Independent active CONVERSION_CHECKER is required',
    'Checker identity, role or scope drift',
    'Checker authority conflicts with approved configuration',
    'Incompatible existing conversion approval policy',
    'Incompatible existing conversion approval step',
    'Incompatible existing inventory approval policy',
    'Incompatible existing inventory approval step',
    'Approval configuration replay drift',
    'Incompatible existing inventory custody configuration',
    'Incompatible existing inventory custody configuration',
    'Active approved company is required',
    'Active local company is required',
    'Administrative authentication is required',
  ];
  const reason =
    error instanceof Error && safeReasons.includes(error.message)
      ? error.message
      : 'configuration or transaction failure';
  process.stderr.write(`Explicit local UAT approval setup failed during ${phase}: ${reason}.\n`);
  process.exitCode = 1;
});
