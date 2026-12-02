import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalExpirationService } from '../src/approval-expiration.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('F0-B.5 PostgreSQL-native approval expiration', () => {
  let db: Database;
  const companyId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const policyId = randomUUID();

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    db = createDatabase(createPool(url));
    await sql`INSERT INTO companies(id,code,name) VALUES (
      ${companyId},${`PG-EXP-${companyId.slice(0, 8)}`},'PostgreSQL expiration test'
    )`.execute(db);
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES (${userId},${companyId},${`pg-exp-${userId.slice(0, 8)}`},'ACTIVE',true,${userId})
    `.execute(db);
    await sql`
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${roleId},${companyId},${`PG_EXP_${roleId.slice(0, 8)}`},'PG expiry checker',${userId})
    `.execute(db);
    await sql`
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,scope_id,condition_json,
        effective_from,created_by
      ) VALUES (
        ${policyId},${companyId},'postgres-native','postgres.expiration.test','COMPANY',
        ${companyId},'{}'::jsonb,now()-interval '1 day',${userId}
      )
    `.execute(db);
  });

  afterAll(async () => db.destroy());

  it('serializes concurrent workers with one expiration and no duplicate evidence or deadlock', async () => {
    const approvalId = randomUUID();
    await sql`
      INSERT INTO approval_requests(
        id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
        policy_snapshot_json,subject_type,subject_id,subject_version_no,action_code,scope_type,
        scope_id,proposed_payload_json,payload_schema_version,payload_hash,requested_by,
        requested_at,current_approver_role_id,step_started_at,expires_at,correlation_id
      ) VALUES (
        ${approvalId},${companyId},${`PG-EXP-${approvalId}`},${userId},${policyId},1,
        '{}'::jsonb,'postgres.expiration.subject',${randomUUID()},1,
        'postgres.expiration.test','COMPANY',${companyId},'{}'::jsonb,1,${'f'.repeat(64)},
        ${userId},now()-interval '1 minute',${roleId},now()-interval '1 minute',
        clock_timestamp(),${randomUUID()}
      )
    `.execute(db);
    const service = new ApprovalExpirationService(db);
    const settled = await Promise.allSettled([service.runBatch(1), service.runBatch(1)]);
    expect(settled.every((result) => result.status === 'fulfilled')).toBe(true);
    // runBatch is not company-scoped: in the shared test database another suite's overdue
    // request may be expired by the second worker, so the batch total can exceed 1. This
    // request being expired exactly once is proven below (version 2, one audit, one event).
    expect(
      settled.reduce(
        (count, result) => count + (result.status === 'fulfilled' ? result.value.expired : 0),
        0,
      ),
    ).toBeGreaterThanOrEqual(1);
    const result = await sql<{
      status: string;
      version_no: number;
      actions: number;
      audits: number;
      events: number;
    }>`
      SELECT request.status,request.version_no,
        (SELECT count(*)::int FROM approval_actions WHERE approval_request_id=request.id) AS actions,
        (SELECT count(*)::int FROM audit_logs
          WHERE entity_id=request.id AND action='approval.request.expired') AS audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE aggregate_id=request.id AND event_type='approval.expired') AS events
      FROM approval_requests request WHERE request.id=${approvalId}
    `.execute(db);
    expect(result.rows[0]).toEqual({
      status: 'EXPIRED',
      version_no: 2,
      actions: 0,
      audits: 1,
      events: 1,
    });
    for (const item of settled) {
      if (item.status === 'rejected') expect(item.reason).not.toMatchObject({ code: '40P01' });
    }
  });
});
