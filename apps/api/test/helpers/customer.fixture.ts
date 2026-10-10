import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { loadApiConfig } from '@tbpsr/config';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import type { ActorContext } from '../../src/common/contracts.js';
import { CustomerMasterService } from '../../src/modules/customer-master/customer.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
export async function customerFixture(db: Database) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = loadApiConfig({
    NODE_ENV: 'test',
    APP_ENV: 'test',
    DATABASE_URL: 'postgresql://test@localhost/test',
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
    PASSWORD_PEPPER: 'isolated-customer-fixture-only',
  });
  const company = randomUUID(),
    role = randomUUID();
  await sql`INSERT INTO companies(id,code,name) VALUES(${company},${company.slice(0, 8)},'Customer isolated fixture')`.execute(
    db,
  );
  const actors: ActorContext[] = [];
  for (let i = 0; i < 3; i++) {
    const actor: ActorContext = {
      companyId: company,
      userId: randomUUID(),
      sessionId: randomUUID(),
      securityEpoch: 1,
      requestId: randomUUID(),
    };
    await sql`INSERT INTO users(id,company_id,username,account_status,created_by) VALUES(${actor.userId},${company},${actor.userId},'ACTIVE',${actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
      VALUES(${actor.sessionId},${company},${actor.userId},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${company},${actor.userId},'COMPANY',${company},'ALLOW',${actor.userId})`.execute(
      db,
    );
    actors.push(actor);
  }
  const actor = actors[0]!,
    noPermission = actors[1]!,
    branchOnly = actors[2]!;
  await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES(${role},${company},'CUSTOMER_TEST','Customer test',false,${actor.userId})`.execute(
    db,
  );
  for (const subject of [actor, branchOnly])
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${company},${subject.userId},${role},now()-interval '1 day',${actor.userId})`.execute(
      db,
    );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${company},${role},id,'ALLOW',${actor.userId} FROM permissions WHERE code LIKE 'master.customer%'`.execute(
    db,
  );
  const audit = new AuditService(),
    outbox = new OutboxService(),
    idempotency = new IdempotencyService();
  const service = new CustomerMasterService(
    db,
    config,
    new AccessPolicyService(db),
    audit,
    idempotency,
    outbox,
  );
  const type = await service.saveType(actor, randomUUID(), { code: 'TEST', name: 'Test type' });
  const input = (overrides: Record<string, unknown> = {}) => ({
    customer_no: randomUUID(),
    customer_type_id: type.id,
    name: `Customer ${randomUUID()}`,
    ...overrides,
  });
  return {
    db,
    config,
    company,
    role,
    actor,
    noPermission,
    branchOnly,
    service,
    type,
    input,
    audit,
    outbox,
  };
}
export type CustomerFixture = Awaited<ReturnType<typeof customerFixture>>;
