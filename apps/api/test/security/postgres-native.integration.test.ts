import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database, type JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import { MasterAdminService } from '../../src/modules/identity-access/master-admin.service.js';
import { lockSystemAdministratorContinuity } from '../../src/modules/identity-access/system-admin-continuity.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import {
  SKU_UNIT_CREATE_ACTION,
  SkuUnitApprovalAdapter,
} from '../../src/modules/reference-master/sku-unit-approval.adapter.js';
import { ApprovalExpirationService } from '../../../worker/src/approval-expiration.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

class NativeApprovalSubjectAdapter implements ApprovalSubjectAdapter {
  readonly subjectType = 'postgres.native_subject';
  readonly module = 'postgres-native';
  readonly supportedActionCodes = ['postgres.native_subject.change'] as const;
  readonly requiresSubjectVersion = true;

  makerPermission(): string {
    return 'approval.request.read';
  }

  supportsPayloadSchemaVersion(_actionCode: string, version: number): boolean {
    return version === 1;
  }

  async readSubject(
    transaction: Parameters<ApprovalSubjectAdapter['readSubject']>[0],
    input: Parameters<ApprovalSubjectAdapter['readSubject']>[1],
  ): Promise<ApprovalSubjectState | null> {
    const result = await sql<{ company_id: string; version_no: number; username: string }>`
      SELECT company_id,version_no,username FROM users
      WHERE company_id=${input.actor.companyId} AND id=${input.subjectId}
    `.execute(transaction);
    const row = result.rows[0];
    return row
      ? {
          companyId: row.company_id,
          versionNo: row.version_no,
          scope: { scopeType: 'COMPANY', scopeId: row.company_id },
          data: { username: row.username },
        }
      : null;
  }

  authorizeSubjectRead(_context: ApprovalAdapterContext): Promise<boolean> {
    void _context;
    return Promise.resolve(true);
  }

  canonicalizeProposal(_context: ApprovalAdapterContext, proposal: unknown): Promise<JsonValue> {
    void _context;
    return Promise.resolve(proposal as JsonValue);
  }

  validateProposal(): Promise<void> {
    return Promise.resolve();
  }

  matchesPolicyCondition(): Promise<boolean> {
    return Promise.resolve(true);
  }

  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const data = context.subject.data as { username: string };
    return Promise.resolve({ username: data.username });
  }

  renderSafeProposedChange(
    _context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    void _context;
    return Promise.resolve(proposal);
  }

  async acquireSubjectLock(context: ApprovalAdapterContext): Promise<void> {
    await sql`SELECT id FROM users WHERE company_id=${context.actor.companyId}
      AND id=${context.subjectId} FOR UPDATE`.execute(context.transaction);
  }

  activateApprovedProposal(): Promise<never> {
    return Promise.reject(new Error('Native concurrency test does not activate a subject'));
  }
}

describe.skipIf(!runNative)('F0-A/F0-B PostgreSQL-native contract verification', () => {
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

  it('serializes concurrent open approval requests for one subject and action', async () => {
    const roleId = randomUUID();
    const policyId = randomUUID();
    const subjectId = randomUUID();
    const actionCode = `postgres.approval.${randomUUID()}`;
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},${`PG_APPROVER_${roleId.slice(0, 8)}`},'PostgreSQL approver',${userId})
    `.execute(db);
    await sql`
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,expires_after_minutes,
        effective_from,created_by
      ) VALUES (
        ${policyId},${companyId},'postgres-native',${actionCode},'COMPANY','{}'::jsonb,60,
        now(),${userId}
      )
    `.execute(db);
    const insertRequest = (id: string, documentNo: string) =>
      sql`
        INSERT INTO approval_requests(
          id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
          policy_snapshot_json,subject_type,subject_id,action_code,scope_type,scope_id,
          proposed_payload_json,payload_schema_version,payload_hash,requested_by,requested_at,
          current_approver_role_id,step_started_at,expires_at,correlation_id
        ) VALUES (
          ${id},${companyId},${documentNo},${userId},${policyId},1,'{}'::jsonb,
          'POSTGRES_NATIVE_SUBJECT',${subjectId},${actionCode},'COMPANY',${companyId},
          '{}'::jsonb,1,${'a'.repeat(64)},${userId},now(),${roleId},now(),
          now()+interval '60 minutes',${id}
        )
      `.execute(db);
    const settled = await Promise.allSettled([
      insertRequest(randomUUID(), `PG-APR-${randomUUID()}`),
      insertRequest(randomUUID(), `PG-APR-${randomUUID()}`),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const count = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM approval_requests
      WHERE company_id=${companyId} AND subject_type='POSTGRES_NATIVE_SUBJECT'
        AND subject_id=${subjectId} AND action_code=${actionCode}
        AND status IN ('PENDING','IN_REVIEW')
    `.execute(db);
    expect(count.rows[0]?.count).toBe(1);
  });

  it('serializes overlapping approval policy intervals at the database boundary', async () => {
    const actionCode = `postgres.policy.${randomUUID()}`;
    const insertPolicy = (id: string, effectiveFrom: string, effectiveTo: string) =>
      sql`
        INSERT INTO approval_policies(
          id,company_id,module,action_code,scope_type,condition_json,effective_from,effective_to,
          created_by
        ) VALUES (
          ${id},${companyId},'postgres-native',${actionCode},'COMPANY','{}'::jsonb,
          ${effectiveFrom},${effectiveTo},${userId}
        )
      `.execute(db);
    const settled = await Promise.allSettled([
      insertPolicy(randomUUID(), '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z'),
      insertPolicy(randomUUID(), '2026-02-01T00:00:00Z', '2026-04-01T00:00:00Z'),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const rejected = settled.find((result) => result.status === 'rejected');
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
      code: '23514',
    });
  });

  it('enforces approval request and action immutability in PostgreSQL', async () => {
    const roleId = randomUUID();
    const policyId = randomUUID();
    const requestId = randomUUID();
    const actionId = randomUUID();
    const actionCode = `postgres.immutable.${randomUUID()}`;
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},${`PG_IMMUTABLE_${roleId.slice(0, 8)}`},'PostgreSQL immutable approver',${userId})
    `.execute(db);
    await sql`
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,effective_from,created_by
      ) VALUES (${policyId},${companyId},'postgres-native',${actionCode},'COMPANY','{}'::jsonb,now(),${userId})
    `.execute(db);
    await sql`
      INSERT INTO approval_requests(
        id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
        policy_snapshot_json,subject_type,subject_id,action_code,scope_type,scope_id,
        proposed_payload_json,payload_schema_version,payload_hash,requested_by,requested_at,
        current_approver_role_id,step_started_at,correlation_id
      ) VALUES (
        ${requestId},${companyId},${`PG-IMM-${requestId}`},${userId},${policyId},1,
        '{}'::jsonb,'POSTGRES_NATIVE_SUBJECT',${randomUUID()},${actionCode},'COMPANY',
        ${companyId},'{}'::jsonb,1,${'b'.repeat(64)},${userId},now(),${roleId},now(),${requestId}
      )
    `.execute(db);
    await expect(
      sql`UPDATE approval_requests SET proposed_payload_json='{"changed":true}'::jsonb,
        version_no=2 WHERE id=${requestId}`.execute(db),
    ).rejects.toThrow('immutable');
    await sql`
      INSERT INTO approval_actions(
        id,company_id,occurred_at,approval_request_id,step_no,actor_id,actor_role_id,action,
        scope_type,scope_id,request_version_before,request_version_after,correlation_id
      ) VALUES (
        ${actionId},${companyId},now(),${requestId},1,${userId},${roleId},'APPROVE',
        'COMPANY',${companyId},1,2,${actionId}
      )
    `.execute(db);
    await expect(
      sql`UPDATE approval_actions SET comment='tampered' WHERE id=${actionId}`.execute(db),
    ).rejects.toThrow('append-only');
    await expect(
      sql`DELETE FROM approval_actions WHERE id=${actionId}`.execute(db),
    ).rejects.toThrow('append-only');
  });

  it('serializes concurrent CTL-03 terminal decisions without deadlock', async () => {
    const tenantId = randomUUID();
    const maker = randomUUID();
    const subjectId = randomUUID();
    const checkerOne = randomUUID();
    const checkerTwo = randomUUID();
    const checkerRole = randomUUID();
    const policyId = randomUUID();
    const approvalId = randomUUID();
    const sessionOne = randomUUID();
    const sessionTwo = randomUUID();
    await sql`INSERT INTO companies(id,code,name) VALUES (
      ${tenantId},${`PG-ACT-${tenantId.slice(0, 8)}`},'PostgreSQL CTL-03 test'
    )`.execute(db);
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES
        (${maker},${tenantId},${`maker-${maker.slice(0, 8)}`},'ACTIVE',true,${maker}),
        (${subjectId},${tenantId},${`subject-${subjectId.slice(0, 8)}`},'ACTIVE',true,${maker}),
        (${checkerOne},${tenantId},${`checker-one-${checkerOne.slice(0, 8)}`},'ACTIVE',true,${maker}),
        (${checkerTwo},${tenantId},${`checker-two-${checkerTwo.slice(0, 8)}`},'ACTIVE',true,${maker})
    `.execute(db);
    await sql`
      INSERT INTO user_sessions(
        id,company_id,user_id,status,client_type,auth_time,last_seen_at,idle_expires_at,
        absolute_expires_at,csrf_token_hash,created_by
      ) VALUES
        (${sessionOne},${tenantId},${checkerOne},'ACTIVE','OPERATIONS_WEB',now(),now(),
          now()+interval '1 hour',now()+interval '1 day',${'c'.repeat(64)},${checkerOne}),
        (${sessionTwo},${tenantId},${checkerTwo},'ACTIVE','OPERATIONS_WEB',now(),now(),
          now()+interval '1 hour',now()+interval '1 day',${'d'.repeat(64)},${checkerTwo})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${checkerRole},${tenantId},${`PG_CHECKER_${checkerRole.slice(0, 8)}`},'PG checker',${maker})
    `.execute(db);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${tenantId},${checkerOne},${checkerRole},now()-interval '1 minute',${maker}),
             (${tenantId},${checkerTwo},${checkerRole},now()-interval '1 minute',${maker})
    `.execute(db);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${tenantId},${checkerRole},id,'ALLOW',${maker}
      FROM permissions WHERE code='approval.action.create'
    `.execute(db);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${tenantId},${checkerOne},'COMPANY',${tenantId},'ALLOW',${maker}),
             (${tenantId},${checkerTwo},'COMPANY',${tenantId},'ALLOW',${maker})
    `.execute(db);
    await sql`
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
      ) VALUES (
        ${policyId},${tenantId},'postgres-native','postgres.native_subject.change','COMPANY',
        ${tenantId},'{}'::jsonb,now()-interval '1 minute',${maker}
      )
    `.execute(db);
    const snapshot = {
      approval_policy_id: policyId,
      approval_policy_version_no: 1,
      module: 'postgres-native',
      action_code: 'postgres.native_subject.change',
      scope_type: 'COMPANY',
      scope_id: tenantId,
      matched_conditions: {},
      effective_from: '2026-01-01T00:00:00.000Z',
      effective_to: null,
      expires_after_minutes: null,
      steps: [
        {
          step_no: 1,
          approver_role_id: checkerRole,
          min_approvals: 1,
          allow_self_approval: false,
          sla_minutes: null,
        },
      ],
    };
    await sql`
      INSERT INTO approval_requests(
        id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
        policy_snapshot_json,subject_type,subject_id,subject_version_no,action_code,scope_type,
        scope_id,proposed_payload_json,payload_schema_version,payload_hash,requested_by,
        requested_at,current_approver_role_id,step_started_at,correlation_id
      ) VALUES (
        ${approvalId},${tenantId},${`PG-ACT-${approvalId}`},${maker},${policyId},1,
        ${JSON.stringify(snapshot)}::jsonb,'postgres.native_subject',${subjectId},1,
        'postgres.native_subject.change','COMPANY',${tenantId},'{}'::jsonb,1,
        ${'e'.repeat(64)},${maker},now()-interval '1 minute',${checkerRole},
        now()-interval '1 minute',${randomUUID()}
      )
    `.execute(db);
    const registry = new ApprovalSubjectAdapterRegistry();
    registry.register(new NativeApprovalSubjectAdapter());
    const service = new ApprovalActionService(
      db,
      registry,
      new AccessPolicyService(db),
      new IdempotencyService(),
      new AuditService(),
      new OutboxService(),
    );
    const makeActor = (actorId: string, sessionId: string): ActorContext => ({
      userId: actorId,
      companyId: tenantId,
      sessionId,
      securityEpoch: 1,
      requestId: randomUUID(),
    });
    const settled = await Promise.allSettled([
      service.record(makeActor(checkerOne, sessionOne), approvalId, randomUUID(), {
        action: 'REJECT',
        comment: 'First decision',
        expectedVersion: 1,
      }),
      service.record(makeActor(checkerTwo, sessionTwo), approvalId, randomUUID(), {
        action: 'REJECT',
        comment: 'Second decision',
        expectedVersion: 1,
      }),
    ]);
    const fulfilled = settled.filter((result) => result.status === 'fulfilled');
    const rejectedResults = settled.filter((result) => result.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejectedResults).toHaveLength(1);
    const rejected = rejectedResults[0];
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).not.toMatchObject({
      code: '40P01',
    });
    const rows = await sql<{
      actions: number;
      approval_audits: number;
      approval_events: number;
      idempotency_keys: number;
      status: string;
      version_no: number;
      subject_version_no: number;
    }>`
      SELECT
        (SELECT count(*)::int FROM approval_actions WHERE approval_request_id=${approvalId}) AS actions,
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=${approvalId} AND action='approval.action.rejected') AS approval_audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=${approvalId} AND event_type='approval.action.recorded') AS approval_events,
        (SELECT count(*)::int FROM idempotency_keys
          WHERE company_id=${tenantId} AND scope='F0B.CTL-03') AS idempotency_keys,
        (SELECT status FROM approval_requests WHERE id=${approvalId}) AS status,
        (SELECT version_no FROM approval_requests WHERE id=${approvalId}) AS version_no,
        (SELECT version_no FROM users WHERE id=${subjectId}) AS subject_version_no
    `.execute(db);
    expect(rows.rows[0]).toEqual({
      actions: 1,
      approval_audits: 1,
      approval_events: 1,
      idempotency_keys: 1,
      status: 'REJECTED',
      version_no: 2,
      subject_version_no: 1,
    });

    const expirationService = new ApprovalExpirationService(db);
    // runBatch sweeps the whole database, and other suites may run at the same time with their own
    // overdue approvals, so the global count is not asserted. What matters is that this already
    // decided approval is never expired, which the query below checks for this request only.
    await expirationService.runBatch();
    const committedFirst = await sql<{
      status: string;
      actions: number;
      expiry_events: number;
    }>`
      SELECT request.status,
        (SELECT count(*)::int FROM approval_actions
          WHERE approval_request_id=request.id) AS actions,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=request.id AND event_type='approval.expired') AS expiry_events
      FROM approval_requests request WHERE request.id=${approvalId}
    `.execute(db);
    expect(committedFirst.rows[0]).toEqual({
      status: 'REJECTED',
      actions: 1,
      expiry_events: 0,
    });
    const expiringApprovalId = randomUUID();
    await sql`
      INSERT INTO approval_requests(
        id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
        policy_snapshot_json,subject_type,subject_id,subject_version_no,action_code,scope_type,
        scope_id,proposed_payload_json,payload_schema_version,payload_hash,requested_by,
        requested_at,current_approver_role_id,step_started_at,expires_at,correlation_id
      ) VALUES (
        ${expiringApprovalId},${tenantId},${`PG-ACT-EXP-${expiringApprovalId}`},${maker},
        ${policyId},1,${JSON.stringify(snapshot)}::jsonb,'postgres.native_subject',${subjectId},1,
        'postgres.native_subject.change','COMPANY',${tenantId},'{}'::jsonb,1,
        ${'f'.repeat(64)},${maker},now()-interval '1 minute',${checkerRole},
        now()-interval '1 minute',clock_timestamp(),${randomUUID()}
      )
    `.execute(db);
    const race = await Promise.allSettled([
      service.record(makeActor(checkerOne, sessionOne), expiringApprovalId, randomUUID(), {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
      expirationService.runBatch(),
    ]);
    expect(race[0]).toMatchObject({ status: 'rejected', reason: { code: 'STATE_CONFLICT' } });
    for (const result of race) {
      if (result.status === 'rejected') expect(result.reason).not.toMatchObject({ code: '40P01' });
    }
    const expiryRace = await sql<{
      status: string;
      version_no: number;
      actions: number;
      audits: number;
      events: number;
      subject_version_no: number;
    }>`
      SELECT request.status,request.version_no,
        (SELECT count(*)::int FROM approval_actions
          WHERE approval_request_id=request.id) AS actions,
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=request.id AND action='approval.request.expired') AS audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=request.id AND event_type='approval.expired') AS events,
        (SELECT version_no FROM users WHERE id=${subjectId}) AS subject_version_no
      FROM approval_requests request WHERE request.id=${expiringApprovalId}
    `.execute(db);
    expect(expiryRace.rows[0]).toEqual({
      status: 'EXPIRED',
      version_no: 2,
      actions: 0,
      audits: 1,
      events: 1,
      subject_version_no: 1,
    });
  });

  it('serializes competing SKU-unit lineage activations with exactly one revision and no overlap', async () => {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const categoryId = randomUUID();
    const productId = randomUUID();
    const skuId = randomUUID();
    const baseUnitId = randomUUID();
    const alternateUnitId = randomUUID();
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${tenantId},${`PG-UOM-${tenantId.slice(0, 8)}`},'PostgreSQL UOM concurrency')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${actorId},${tenantId},${`uom-${actorId.slice(0, 8)}`},'ACTIVE',true,${actorId})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${categoryId},${tenantId},'UOM','UOM',${actorId})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${baseUnitId},${tenantId},'EA','Each','COUNT',0,${actorId}),
      (${alternateUnitId},${tenantId},'CASE','Case','COUNT',0,${actorId})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
      (${productId},${tenantId},'UOM-P','UOM Product',${categoryId},${actorId})`.execute(db);
    await db.transaction().execute(async (trx) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES (${skuId},${tenantId},${productId},'UOM-SKU',${baseUnitId},${actorId})`.execute(trx);
      await sql`INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,
        effective_from,created_by) VALUES
        (${randomUUID()},${tenantId},${skuId},${baseUnitId},1.00000000,
          now()-interval '1 day',${actorId})`.execute(trx);
    });
    const registry = new ApprovalSubjectAdapterRegistry();
    const adapter = new SkuUnitApprovalAdapter(registry);
    adapter.onModuleInit();
    const effectiveFrom = new Date(Date.now() + 60 * 60_000).toISOString();
    const proposal: JsonValue = {
      change_kind: 'CREATE_ALTERNATE',
      sku_id: skuId,
      unit_id: alternateUnitId,
      current_sku_unit_id: null,
      conversion_to_base: '24.00000000',
      allow_sales: true,
      allow_purchase: true,
      effective_from: effectiveFrom,
      effective_to: null,
    };
    const activate = () =>
      db.transaction().execute(async (trx) => {
        const context: ApprovalAdapterContext = {
          transaction: trx,
          actor: {
            userId: actorId,
            companyId: tenantId,
            sessionId: randomUUID(),
            securityEpoch: 1,
            requestId: randomUUID(),
          },
          actionCode: SKU_UNIT_CREATE_ACTION,
          subjectId: skuId,
          subject: {
            companyId: tenantId,
            versionNo: 1,
            scope: { scopeType: 'COMPANY', scopeId: tenantId },
            data: {
              id: skuId,
              company_id: tenantId,
              sku: 'UOM-SKU',
              base_unit_id: baseUnitId,
              version_no: 1,
              active: true,
            },
          },
        };
        await adapter.acquireSubjectLock(context);
        return adapter.activateApprovedProposal(context, proposal, 1);
      });
    const settled = await Promise.allSettled([activate(), activate()]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const loser = settled.find((result) => result.status === 'rejected');
    expect(loser && loser.status === 'rejected' ? loser.reason : null).toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(loser && loser.status === 'rejected' ? loser.reason : null).not.toMatchObject({
      code: '40P01',
    });
    const result = await sql<{ revisions: number; overlaps: number }>`SELECT
      count(*)::int AS revisions,
      (SELECT count(*)::int FROM sku_units left_revision
       JOIN sku_units right_revision
         ON right_revision.company_id=left_revision.company_id
        AND right_revision.sku_id=left_revision.sku_id
        AND right_revision.unit_id=left_revision.unit_id
        AND right_revision.id<>left_revision.id
        AND tstzrange(right_revision.effective_from,right_revision.effective_to,'[)') &&
            tstzrange(left_revision.effective_from,left_revision.effective_to,'[)')
       WHERE left_revision.company_id=${tenantId} AND left_revision.sku_id=${skuId}
         AND left_revision.unit_id=${alternateUnitId}) AS overlaps
      FROM sku_units WHERE company_id=${tenantId} AND sku_id=${skuId}
        AND unit_id=${alternateUnitId}`.execute(db);
    expect(result.rows[0]).toEqual({ revisions: 1, overlaps: 0 });
  });
});
