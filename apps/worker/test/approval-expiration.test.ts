import { randomUUID } from 'node:crypto';
import {
  appendAuditLog,
  appendOutboxEvent,
  type ApprovalRequestStatus,
  type Database,
} from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApprovalExpirationService,
  type ApprovalExpirationDependencies,
} from '../src/approval-expiration.js';

const companyId = randomUUID();
const userId = randomUUID();
const roleId = randomUUID();
const policyId = randomUUID();

interface SeededRequest {
  id: string;
  subjectId: string;
}

describe('F0-B.5 approval expiration worker — DEC-F0B-01 / F0B-EXP-001', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    await sql`INSERT INTO companies(id,code,name) VALUES (${companyId},'EXPIRY','Expiry worker')`.execute(
      db,
    );
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${userId},${companyId},'expiry-owner','ACTIVE',true,${userId})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},'EXPIRY_CHECKER','Expiry checker',${userId})
    `.execute(db);
    await sql`
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,scope_id,condition_json,
        effective_from,created_by
      ) VALUES (
        ${policyId},${companyId},'approval-expiration','approval.expiration.test','COMPANY',
        ${companyId},'{}'::jsonb,now()-interval '1 day',${userId}
      )
    `.execute(db);
  }, 60_000);

  afterAll(async () => close());

  async function seedRequest(
    input: {
      status?: ApprovalRequestStatus;
      expiresAt?: Date | null;
      slaDueAt?: Date | null;
    } = {},
  ): Promise<SeededRequest> {
    const id = randomUUID();
    const subjectId = randomUUID();
    const status = input.status ?? 'PENDING';
    const terminal = !['PENDING', 'IN_REVIEW'].includes(status);
    await sql`
      INSERT INTO approval_requests(
        id,company_id,document_no,status,created_by,approval_policy_id,
        approval_policy_version_no,policy_snapshot_json,subject_type,subject_id,
        subject_version_no,action_code,scope_type,scope_id,proposed_payload_json,
        payload_schema_version,payload_hash,requested_by,requested_at,current_step_no,
        current_approver_role_id,step_started_at,sla_due_at,expires_at,decision_at,correlation_id
      ) VALUES (
        ${id},${companyId},${`EXP-${id}`},${status},${userId},${policyId},1,
        '{}'::jsonb,'approval.expiration.subject',${subjectId},1,'approval.expiration.test',
        'COMPANY',${companyId},'{}'::jsonb,1,${'a'.repeat(64)},${userId},
        now()-interval '2 hours',1,${terminal ? null : roleId},now()-interval '2 hours',
        ${input.slaDueAt ?? null},${input.expiresAt ?? null},${terminal ? new Date() : null},
        ${randomUUID()}
      )
    `.execute(db);
    return { id, subjectId };
  }

  async function state(id: string) {
    const result = await sql<{
      status: string;
      version_no: number;
      current_approver_role_id: string | null;
      decision_at: Date | null;
      updated_by: string | null;
      actions: number;
      audits: number;
      system_audits: number;
      events: number;
    }>`
      SELECT request.status,request.version_no,request.current_approver_role_id,
             request.decision_at,request.updated_by,
        (SELECT count(*)::int FROM approval_actions WHERE approval_request_id=request.id) AS actions,
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=request.id AND action='approval.request.expired') AS audits,
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=request.id AND action='approval.request.expired'
            AND actor_type='SYSTEM' AND actor_user_id IS NULL) AS system_audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=request.id AND event_type='approval.expired') AS events
      FROM approval_requests request WHERE request.id=${id}
    `.execute(db);
    return result.rows[0]!;
  }

  it('keeps SLA-overdue requests open and never expires a null deadline', async () => {
    const request = await seedRequest({
      expiresAt: null,
      slaDueAt: new Date(Date.now() - 60_000),
    });
    expect(await new ApprovalExpirationService(db).runBatch()).toEqual({ claimed: 0, expired: 0 });
    expect(await state(request.id)).toMatchObject({
      status: 'PENDING',
      version_no: 1,
      decision_at: null,
      actions: 0,
      audits: 0,
      events: 0,
    });
  });

  it('expires PENDING and IN_REVIEW requests at or after the exact deadline without subject action', async () => {
    const pending = await seedRequest({ expiresAt: new Date(Date.now() - 1) });
    const inReview = await seedRequest({
      status: 'IN_REVIEW',
      expiresAt: new Date(Date.now()),
    });
    const result = await new ApprovalExpirationService(db).runBatch();
    expect(result).toEqual({ claimed: 2, expired: 2 });
    for (const request of [pending, inReview]) {
      expect(await state(request.id)).toMatchObject({
        status: 'EXPIRED',
        version_no: 2,
        current_approver_role_id: null,
        updated_by: null,
        actions: 0,
        audits: 1,
        system_audits: 1,
        events: 1,
      });
      expect((await state(request.id)).decision_at).toBeInstanceOf(Date);
    }
  });

  it.each(['APPROVED', 'REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'] as const)(
    'ignores terminal %s requests',
    async (status) => {
      const terminal = await seedRequest({
        status,
        expiresAt: new Date(Date.now() - 60_000),
      });
      expect((await new ApprovalExpirationService(db).runBatch()).expired).toBe(0);
      expect(await state(terminal.id)).toMatchObject({ status, audits: 0, events: 0 });
    },
  );

  it('makes repeated worker runs safe without duplicate expiry evidence', async () => {
    const due = await seedRequest({ expiresAt: new Date(Date.now() - 60_000) });
    const service = new ApprovalExpirationService(db);
    expect((await service.runBatch()).expired).toBe(1);
    expect((await service.runBatch()).expired).toBe(0);
    expect(await state(due.id)).toMatchObject({ status: 'EXPIRED', audits: 1, events: 1 });
  });

  it.each(['audit', 'outbox'] as const)(
    'rolls back the request and all evidence when %s persistence fails',
    async (failure) => {
      const request = await seedRequest({ expiresAt: new Date(Date.now() - 60_000) });
      const dependencies: ApprovalExpirationDependencies = {
        appendAudit:
          failure === 'audit'
            ? () => Promise.reject(new Error('Injected audit failure'))
            : appendAuditLog,
        appendOutbox:
          failure === 'outbox'
            ? () => Promise.reject(new Error('Injected outbox failure'))
            : appendOutboxEvent,
      };
      await expect(new ApprovalExpirationService(db, dependencies).runBatch()).rejects.toThrow(
        `Injected ${failure} failure`,
      );
      expect(await state(request.id)).toMatchObject({
        status: 'PENDING',
        version_no: 1,
        decision_at: null,
        actions: 0,
        audits: 0,
        events: 0,
      });
    },
  );
});
