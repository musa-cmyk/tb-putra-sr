import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { loadApiConfig } from '@tbpsr/config';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { AuthService } from '../../../apps/api/src/modules/authentication/auth.service.js';
import { AuthRateLimiter } from '../../../apps/api/src/modules/authentication/auth-rate-limiter.service.js';
import { AuditService } from '../../../apps/api/src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../../apps/api/src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../../apps/api/src/modules/outbox/outbox.service.js';
import { bootstrapTenant } from '../../bootstrap-tenant/src/bootstrap.js';
import { bootstrapUatAuthority } from '../../bootstrap-uat-authority/src/bootstrap.js';
import { bootstrapUatChecker } from '../src/bootstrap.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const config = loadApiConfig({
  NODE_ENV: 'test',
  APP_ENV: 'development',
  DATABASE_URL: 'postgresql://test:test@localhost/test',
  API_ALLOWED_ORIGINS: 'https://ops.test,http://127.0.0.1:13000',
  TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
  JWT_ISSUER: 'https://api.test',
  JWT_AUDIENCE: 'uat-test',
  JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  TOKEN_HMAC_KEY_ID: 'test',
  TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
  ENCRYPTION_KEY_ID: 'test',
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
  PASSWORD_PEPPER_ID: 'test',
  PASSWORD_PEPPER: 'test-only-pepper-long-enough-for-UAT',
});
export const password = 'test-only-UAT-credential-1234';
// Native verification uses a separately provisioned, migrated disposable database.
export async function checkerTestDatabase() {
  if (!process.env.UAT_POSTGRES_URL) return createTestDatabase();
  const database = createDatabase(createPool(process.env.UAT_POSTGRES_URL));
  return { database, close: () => database.destroy() };
}
export async function uatFixture(db: Database, withChecker = true, browserHostname = false) {
  const suffix = randomUUID().slice(0, 8);
  const input = {
    companyCode: `UAT_${suffix.toUpperCase()}`,
    administratorUsername: `maker-${suffix}`,
    checkerUsername: `checker-${suffix}`,
    checkerPassword: password,
  };
  const hostname = `ops-${suffix}.${browserHostname ? 'localhost' : 'test'}`;
  const tenant = await bootstrapTenant(db, config, {
    companyCode: input.companyCode,
    companyName: 'Explicit UAT test',
    administratorUsername: input.administratorUsername,
    administratorPassword: password,
    administratorEmail: null,
    operationsHostname: hostname,
  });
  await bootstrapUatAuthority(db, config, input);
  const checker = withChecker ? await bootstrapUatChecker(db, config, input) : undefined;
  const auth = new AuthService(
    db,
    config,
    new AuditService(),
    new IdempotencyService(),
    new OutboxService(),
    new AuthRateLimiter(config),
  );
  const login = await auth.login(tenant.company_id, randomUUID(), suffix, randomUUID(), {
    username: input.administratorUsername,
    password,
    client_type: 'OPERATIONS_WEB',
  });
  if ('error' in login || typeof login.data.access_token !== 'string')
    throw new Error('Test login failed');
  const actor = await auth.validateAccessToken(login.data.access_token, randomUUID());
  return { input, tenant, checker, auth, actor, token: login.data.access_token, hostname };
}
