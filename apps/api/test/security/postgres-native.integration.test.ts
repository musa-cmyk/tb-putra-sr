import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import { MasterAdminService } from '../../src/modules/identity-access/master-admin.service.js';
import { lockSystemAdministratorContinuity } from '../../src/modules/identity-access/system-admin-continuity.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('F0-A PostgreSQL-native contract verification', () => {
  let db: Database;
  let admin: MasterAdminService;
  let iam: IamAdministrationService;
  const companyId = randomUUID();
  const userId = randomUUID();

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    db = createDatabase(createPool(url));
    const audit = new AuditService();
    const idempotency = new IdempotencyService();
    const outbox = new OutboxService();
    admin = new MasterAdminService(db, audit, idempotency, outbox);
    iam = new IamAdministrationService(db, new AccessPolicyService(db), audit, idempotency, outbox);
    await sql`INSERT INTO companies(id,code,name) VALUES (${companyId},${`PG-${companyId.slice(0, 8)}`},'PostgreSQL native test')`.execute(
      db,
    );
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${userId},${companyId},${`pg-${userId.slice(0, 8)}`},'ACTIVE',true,${userId})
    `.execute(db);
    await sql`UPDATE companies SET created_by=${userId},updated_by=${userId} WHERE id=${companyId}`.execute(
      db,
    );
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('executes against PostgreSQL 17.9', async () => {
    const version = await sql<{ server_version: string }>`SHOW server_version`.execute(db);
    expect(version.rows[0]?.server_version).toMatch(/^17\.9(?:\s|$)/);
  });

  it('serializes a concurrent idempotency claim to one completed record', async () => {
    const service = new IdempotencyService();
    const key = randomUUID();
    const requestHash = service.requestHash({ command: 'postgres-native' });
    const command = () =>
      db.transaction().execute(async (trx) => {
        const claim = await service.claim(trx, {
          companyId,
          actorId: userId,
          scope: 'POSTGRES_NATIVE',
          key,
          requestHash,
        });
        if (claim.replay) return claim.responseJson;
        const response = { result: 'created' } as const;
        await service.complete(trx, {
          id: claim.id,
          actorId: userId,
          responseCode: 200,
          responseJson: response,
        });
        return response;
      });
    expect(await Promise.all([command(), command()])).toEqual([
      { result: 'created' },
      { result: 'created' },
    ]);
    const count = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM idempotency_keys
      WHERE company_id=${companyId} AND scope='POSTGRES_NATIVE' AND key_value=${key}
    `.execute(db);
    expect(count.rows[0]?.count).toBe(1);
  });

  it('serializes concurrent audit appends into one unbroken tenant chain', async () => {
    const service = new AuditService();
    const append = (action: string) =>
      db.transaction().execute((trx) =>
        service.append(trx, {
          companyId,
          actorUserId: userId,
          actorType: 'USER',
          action,
          entityType: 'user',
          entityId: userId,
          requestId: randomUUID(),
        }),
      );
    await Promise.all([append('postgres.audit.first'), append('postgres.audit.second')]);
    const rows = await sql<{ entry_hash: string; prev_hash: string | null }>`
      SELECT entry_hash,prev_hash FROM audit_logs
      WHERE company_id=${companyId} ORDER BY occurred_at,id
    `.execute(db);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0]?.prev_hash).toBeNull();
    expect(rows.rows[1]?.prev_hash).toBe(rows.rows[0]?.entry_hash);
  });

  it('enforces hierarchy and non-overlapping role intervals in PostgreSQL', async () => {
    const roleId = randomUUID();
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},${`PG_ROLE_${roleId.slice(0, 8)}`},'PostgreSQL role',${userId})
    `.execute(db);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${userId},${roleId},now(),${userId})
    `.execute(db);
    await expect(
      sql`
        INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES (${companyId},${userId},${roleId},now()+interval '1 second',${userId})
      `.execute(db),
    ).rejects.toThrow();
    await expect(
      sql`
        INSERT INTO user_sessions(
          id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,
          absolute_expires_at,selected_warehouse_id,csrf_token_hash,created_by
        ) VALUES (
          ${randomUUID()},${companyId},${userId},'OPERATIONS_WEB',now(),now(),
          now()+interval '1 hour',now()+interval '1 day',${randomUUID()},${'a'.repeat(64)},${userId}
        )
      `.execute(db),
    ).rejects.toThrow();
  });

  it('serializes concurrent overlapping role assignments at the database boundary', async () => {
    const roleId = randomUUID();
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},${`PG_RACE_${roleId.slice(0, 8)}`},'PostgreSQL concurrent role',${userId})
    `.execute(db);
    const insertAt = (seconds: number) =>
      sql`
        INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES (${companyId},${userId},${roleId},now()+(${seconds} * interval '1 second'),${userId})
      `.execute(db);
    const settled = await Promise.allSettled([insertAt(1), insertAt(2)]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  it('uses one canonical company advisory-lock domain for continuity mutations', async () => {
    let releaseLock!: () => void;
    let reportLocked!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      reportLocked = resolve;
    });
    const holder = db.transaction().execute(async (trx) => {
      await lockSystemAdministratorContinuity(trx, companyId);
      reportLocked();
      await release;
    });
    await locked;
    try {
      const competing = await sql<{ acquired: boolean }>`
        SELECT pg_try_advisory_xact_lock(
          hashtextextended(${`system-admin-continuity:${companyId}`}, 0)
        ) AS acquired
      `.execute(db);
      expect(competing.rows[0]?.acquired).toBe(false);
    } finally {
      releaseLock();
      await holder;
    }
  });

  it.each([
    ['role removals', 'ROLE'],
    ['user deactivations', 'DEACTIVATE'],
    ['company-scope removals', 'SCOPE'],
  ] as const)(
    'serializes concurrent %s so one usable SYSTEM_ADMIN remains without deadlock',
    async (_label, mutationType) => {
      const continuityCompanyId = randomUUID();
      const managerId = randomUUID();
      const adminOneId = randomUUID();
      const adminTwoId = randomUUID();
      const systemRoleId = randomUUID();
      await sql`
        INSERT INTO companies(id,code,name)
        VALUES (${continuityCompanyId},${`PG-CONT-${continuityCompanyId.slice(0, 8)}`},'PostgreSQL continuity test')
      `.execute(db);
      await sql`
        INSERT INTO users(id,company_id,username,account_status,active,created_by)
        VALUES
          (${managerId},${continuityCompanyId},${`pg-manager-${managerId.slice(0, 8)}`},'ACTIVE',true,${managerId}),
          (${adminOneId},${continuityCompanyId},${`pg-admin-one-${adminOneId.slice(0, 8)}`},'ACTIVE',true,${managerId}),
          (${adminTwoId},${continuityCompanyId},${`pg-admin-two-${adminTwoId.slice(0, 8)}`},'ACTIVE',true,${managerId})
      `.execute(db);
      await sql`
        INSERT INTO roles(id,company_id,code,name,system_role,created_by)
        VALUES (${systemRoleId},${continuityCompanyId},'SYSTEM_ADMIN','System Administrator',true,${managerId})
      `.execute(db);
      await sql`
        INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES
          (${continuityCompanyId},${adminOneId},${systemRoleId},now(),${managerId}),
          (${continuityCompanyId},${adminTwoId},${systemRoleId},now(),${managerId})
      `.execute(db);
      await sql`
        INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
        VALUES
          (${continuityCompanyId},${adminOneId},'COMPANY',${continuityCompanyId},'ALLOW',${managerId}),
          (${continuityCompanyId},${adminTwoId},'COMPANY',${continuityCompanyId},'ALLOW',${managerId})
      `.execute(db);
      const actor = {
        userId: managerId,
        companyId: continuityCompanyId,
        sessionId: randomUUID(),
        securityEpoch: 1,
        requestId: randomUUID(),
      };
      const companyScopeKey = Buffer.from(`COMPANY:${continuityCompanyId}:ALLOW`).toString(
        'base64url',
      );
      const mutation = (adminId: string) => {
        if (mutationType === 'ROLE') {
          return iam.revokeRole(actor, adminId, systemRoleId, `pg-role-${adminId}`);
        }
        if (mutationType === 'DEACTIVATE') {
          return admin.deactivateUser(actor, `pg-deactivate-${adminId}`, adminId, 1);
        }
        return iam.revokeScope(actor, adminId, companyScopeKey, `pg-scope-${adminId}`);
      };

      const settled = await Promise.allSettled([mutation(adminOneId), mutation(adminTwoId)]);
      expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const rejected = settled.find((result) => result.status === 'rejected');
      expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
        code: 'STATE_CONFLICT',
      });
      expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).not.toMatchObject(
        {
          code: '40P01',
        },
      );
      const usable = await sql<{ count: number }>`
        SELECT count(DISTINCT ur.user_id)::int AS count
        FROM user_roles ur
        JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
        JOIN users u ON u.id=ur.user_id AND u.company_id=ur.company_id
        WHERE ur.company_id=${continuityCompanyId}
          AND r.code='SYSTEM_ADMIN' AND r.system_role=true AND r.active=true
          AND u.active=true AND u.account_status='ACTIVE'
          AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
          AND EXISTS(SELECT 1 FROM user_scopes us
            WHERE us.company_id=${continuityCompanyId} AND us.user_id=ur.user_id
              AND us.scope_type='COMPANY' AND us.scope_id=${continuityCompanyId}
              AND us.effect='ALLOW')
      `.execute(db);
      expect(usable.rows[0]?.count).toBe(1);
    },
  );
});
