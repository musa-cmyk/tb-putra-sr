import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrationsDirectory = resolve(fileURLToPath(new URL('../migrations', import.meta.url)));

const ids = {
  companyA: '30000000-0000-4000-8000-000000000001',
  companyB: '30000000-0000-4000-8000-000000000002',
  userA: '30000000-0000-4000-8000-000000000003',
  userB: '30000000-0000-4000-8000-000000000004',
  roleA: '30000000-0000-4000-8000-000000000005',
  roleB: '30000000-0000-4000-8000-000000000006',
  policyA: '30000000-0000-4000-8000-000000000007',
  policyB: '30000000-0000-4000-8000-000000000008',
  branchA: '30000000-0000-4000-8000-000000000009',
} as const;

interface RequestFixture {
  id: string;
  documentNo: string;
  subjectId: string;
  companyId?: string;
  policyId?: string;
  requestedBy?: string;
  roleId?: string | null;
  scopeType?: 'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER';
  scopeId?: string;
  status?: string;
  decisionAt?: string | null;
  expiresAt?: string | null;
  postedAt?: string | null;
}

function insertRequestSql(fixture: RequestFixture): string {
  const companyId = fixture.companyId ?? ids.companyA;
  const policyId = fixture.policyId ?? ids.policyA;
  const requestedBy = fixture.requestedBy ?? ids.userA;
  const roleId = fixture.roleId === undefined ? ids.roleA : fixture.roleId;
  const scopeType = fixture.scopeType ?? 'COMPANY';
  const scopeId = fixture.scopeId ?? companyId;
  const status = fixture.status ?? 'PENDING';
  const decisionAt = fixture.decisionAt ? `'${fixture.decisionAt}'` : 'NULL';
  const expiresAt = fixture.expiresAt ? `'${fixture.expiresAt}'` : 'NULL';
  const postedAt = fixture.postedAt ? `'${fixture.postedAt}'` : 'NULL';
  const currentRole = roleId ? `'${roleId}'` : 'NULL';
  return `
    INSERT INTO approval_requests(
      id,company_id,document_no,status,created_by,posted_at,approval_policy_id,
      approval_policy_version_no,policy_snapshot_json,subject_type,subject_id,
      action_code,scope_type,scope_id,proposed_payload_json,payload_schema_version,
      payload_hash,requested_by,requested_at,current_approver_role_id,step_started_at,
      expires_at,decision_at,correlation_id
    ) VALUES (
      '${fixture.id}','${companyId}','${fixture.documentNo}','${status}','${requestedBy}',
      ${postedAt},'${policyId}',1,'{}','TEST_SUBJECT','${fixture.subjectId}',
      'test.approval','${scopeType}','${scopeId}','{}',1,repeat('a',64),'${requestedBy}',
      '2026-09-14T00:00:00Z',${currentRole},'2026-09-14T00:00:00Z',${expiresAt},
      ${decisionAt},'${fixture.id}'
    )
  `;
}

function insertActionSql(
  id: string,
  requestId: string,
  actorId = ids.userA,
  roleId = ids.roleA,
  companyId = ids.companyA,
): string {
  return `
    INSERT INTO approval_actions(
      id,company_id,occurred_at,approval_request_id,step_no,actor_id,actor_role_id,
      action,comment,scope_type,scope_id,request_version_before,request_version_after,
      correlation_id
    ) VALUES (
      '${id}','${companyId}','2026-09-14T00:01:00Z','${requestId}',1,'${actorId}',
      '${roleId}','APPROVE',NULL,'COMPANY','${companyId}',1,2,'${id}'
    )
  `;
}

describe('F0-B.1 approval execution database contract', () => {
  const db = new PGlite({ extensions: { btree_gist } });

  beforeAll(async () => {
    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of files) {
      await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
    }
    await db.exec(`
      INSERT INTO companies(id,code,name) VALUES
        ('${ids.companyA}','F0B-A','F0-B Company A'),
        ('${ids.companyB}','F0B-B','F0-B Company B');
      INSERT INTO users(id,company_id,username,account_status,created_by) VALUES
        ('${ids.userA}','${ids.companyA}','f0b-user-a','ACTIVE','${ids.userA}'),
        ('${ids.userB}','${ids.companyB}','f0b-user-b','ACTIVE','${ids.userB}');
      INSERT INTO roles(id,company_id,code,name,created_by) VALUES
        ('${ids.roleA}','${ids.companyA}','F0B_APPROVER_A','F0-B Approver A','${ids.userA}'),
        ('${ids.roleB}','${ids.companyB}','F0B_APPROVER_B','F0-B Approver B','${ids.userB}');
      INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
        ('${ids.branchA}','${ids.companyA}','F0B-A1','F0-B Branch A','{}','${ids.userA}');
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,expires_after_minutes,
        effective_from,created_by
      ) VALUES
        ('${ids.policyA}','${ids.companyA}','test','test.approval','COMPANY','{}',60,
          '2026-01-01T00:00:00Z','${ids.userA}'),
        ('${ids.policyB}','${ids.companyB}','test','test.approval','COMPANY','{}',NULL,
          '2026-01-01T00:00:00Z','${ids.userB}');
    `);
  }, 60_000);

  afterAll(async () => db.close());

  it('enforces same-company policy, actor, role, request, and scope references', async () => {
    await expect(
      db.exec(`INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,
        created_by
      ) VALUES (
        '31000000-0000-4000-8000-000000000000','${ids.companyB}','test',
        'cross.tenant.scope','BRANCH','${ids.branchA}','{}','2026-01-01T00:00:00Z',
        '${ids.userB}'
      )`),
    ).rejects.toThrow('same company');

    await expect(
      db.exec(
        insertRequestSql({
          id: '31000000-0000-4000-8000-000000000001',
          documentNo: 'APR-XTENANT-POLICY',
          subjectId: '31000000-0000-4000-8000-000000000002',
          companyId: ids.companyB,
          policyId: ids.policyA,
          requestedBy: ids.userB,
          roleId: ids.roleB,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      db.exec(
        insertRequestSql({
          id: '31000000-0000-4000-8000-000000000003',
          documentNo: 'APR-XTENANT-SCOPE',
          subjectId: '31000000-0000-4000-8000-000000000004',
          companyId: ids.companyB,
          policyId: ids.policyB,
          requestedBy: ids.userB,
          roleId: ids.roleB,
          scopeType: 'BRANCH',
          scopeId: ids.branchA,
        }),
      ),
    ).rejects.toThrow('same company');

    const requestId = '31000000-0000-4000-8000-000000000005';
    await db.exec(
      insertRequestSql({
        id: requestId,
        documentNo: 'APR-XTENANT-ACTION',
        subjectId: '31000000-0000-4000-8000-000000000006',
      }),
    );
    await expect(
      db.exec(
        insertActionSql('31000000-0000-4000-8000-000000000007', requestId, ids.userB, ids.roleA),
      ),
    ).rejects.toThrow();
    await expect(
      db.exec(
        insertActionSql('31000000-0000-4000-8000-000000000008', requestId, ids.userA, ids.roleB),
      ),
    ).rejects.toThrow();
    await expect(
      db.exec(
        insertActionSql(
          '31000000-0000-4000-8000-000000000009',
          requestId,
          ids.userB,
          ids.roleB,
          ids.companyB,
        ),
      ),
    ).rejects.toThrow();
  });

  it('keeps policy and proposal identity fields immutable', async () => {
    const requestId = '32000000-0000-4000-8000-000000000001';
    await db.exec(
      insertRequestSql({
        id: requestId,
        documentNo: 'APR-IMMUTABLE',
        subjectId: '32000000-0000-4000-8000-000000000002',
      }),
    );
    await expect(
      db.exec(`UPDATE approval_requests SET proposed_payload_json='{"changed":true}',
        version_no=2 WHERE id='${requestId}'`),
    ).rejects.toThrow('immutable');
    await expect(
      db.exec(`UPDATE approval_requests SET policy_snapshot_json='{"changed":true}',
        version_no=2 WHERE id='${requestId}'`),
    ).rejects.toThrow('immutable');
    await expect(db.exec(`DELETE FROM approval_requests WHERE id='${requestId}'`)).rejects.toThrow(
      'cannot be deleted',
    );
  });

  it('makes approval actions append-only', async () => {
    const requestId = '33000000-0000-4000-8000-000000000001';
    const actionId = '33000000-0000-4000-8000-000000000003';
    await db.exec(
      insertRequestSql({
        id: requestId,
        documentNo: 'APR-APPEND-ONLY',
        subjectId: '33000000-0000-4000-8000-000000000002',
      }),
    );
    await db.exec(insertActionSql(actionId, requestId));
    await expect(
      db.exec(`UPDATE approval_actions SET comment='tampered' WHERE id='${actionId}'`),
    ).rejects.toThrow('append-only');
    await expect(db.exec(`DELETE FROM approval_actions WHERE id='${actionId}'`)).rejects.toThrow(
      'append-only',
    );
  });

  it('allows only one action per actor, request, and step', async () => {
    const requestId = '34000000-0000-4000-8000-000000000001';
    await db.exec(
      insertRequestSql({
        id: requestId,
        documentNo: 'APR-ONE-ACTION',
        subjectId: '34000000-0000-4000-8000-000000000002',
      }),
    );
    await db.exec(insertActionSql('34000000-0000-4000-8000-000000000003', requestId));
    await expect(
      db.exec(insertActionSql('34000000-0000-4000-8000-000000000004', requestId)),
    ).rejects.toThrow();
  });

  it('allows only one open request per company, subject, and action', async () => {
    const firstId = '35000000-0000-4000-8000-000000000001';
    const secondId = '35000000-0000-4000-8000-000000000002';
    const subjectId = '35000000-0000-4000-8000-000000000003';
    await db.exec(insertRequestSql({ id: firstId, documentNo: 'APR-OPEN-1', subjectId }));
    await expect(
      db.exec(insertRequestSql({ id: secondId, documentNo: 'APR-OPEN-2', subjectId })),
    ).rejects.toThrow();
    await db.exec(`UPDATE approval_requests
      SET status='REJECTED',decision_at='2026-09-14T00:02:00Z',current_approver_role_id=NULL,
        version_no=2,updated_at='2026-09-14T00:02:00Z',updated_by='${ids.userA}'
      WHERE id='${firstId}'`);
    await expect(
      db.exec(`UPDATE approval_requests SET note='tampered',version_no=3 WHERE id='${firstId}'`),
    ).rejects.toThrow('terminal');
    await db.exec(insertRequestSql({ id: secondId, documentNo: 'APR-OPEN-2', subjectId }));
  });

  it('enforces status, decision, posting, version, and request timestamp consistency', async () => {
    await expect(
      db.exec(
        insertRequestSql({
          id: '36000000-0000-4000-8000-000000000001',
          documentNo: 'APR-OPEN-DECIDED',
          subjectId: '36000000-0000-4000-8000-000000000002',
          decisionAt: '2026-09-14T00:01:00Z',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      db.exec(
        insertRequestSql({
          id: '36000000-0000-4000-8000-000000000003',
          documentNo: 'APR-TERMINAL-OPEN',
          subjectId: '36000000-0000-4000-8000-000000000004',
          status: 'APPROVED',
          roleId: null,
        }),
      ),
    ).rejects.toThrow();
    await expect(
      db.exec(
        insertRequestSql({
          id: '36000000-0000-4000-8000-000000000005',
          documentNo: 'APR-POSTED',
          subjectId: '36000000-0000-4000-8000-000000000006',
          postedAt: '2026-09-14T00:01:00Z',
        }),
      ),
    ).rejects.toThrow();

    const requestId = '36000000-0000-4000-8000-000000000007';
    await db.exec(
      insertRequestSql({
        id: requestId,
        documentNo: 'APR-VERSION',
        subjectId: '36000000-0000-4000-8000-000000000008',
      }),
    );
    await expect(
      db.exec(`UPDATE approval_requests SET note='no version increment' WHERE id='${requestId}'`),
    ).rejects.toThrow('increment by one');
  });

  it('validates policy expiration and immutable request expiry boundaries', async () => {
    await expect(
      db.exec(`INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,expires_after_minutes,
        effective_from,created_by
      ) VALUES (
        '37000000-0000-4000-8000-000000000001','${ids.companyA}','test','expiry.zero',
        'COMPANY','{}',0,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,expires_after_minutes,
        effective_from,created_by
      ) VALUES (
        '37000000-0000-4000-8000-000000000002','${ids.companyA}','test','expiry.negative',
        'COMPANY','{}',-1,'2026-01-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow();
    await expect(
      db.exec(
        insertRequestSql({
          id: '37000000-0000-4000-8000-000000000003',
          documentNo: 'APR-EXPIRY-INVALID',
          subjectId: '37000000-0000-4000-8000-000000000004',
          expiresAt: '2026-09-14T00:00:00Z',
        }),
      ),
    ).rejects.toThrow();
  });

  it('rejects overlapping active approval policy intervals', async () => {
    await db.exec(`INSERT INTO approval_policies(
      id,company_id,module,action_code,scope_type,condition_json,effective_from,effective_to,
      created_by
    ) VALUES (
      '38000000-0000-4000-8000-000000000001','${ids.companyA}','test','overlap.test',
      'COMPANY','{}','2026-01-01T00:00:00Z','2026-03-01T00:00:00Z','${ids.userA}'
    )`);
    await expect(
      db.exec(`INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,condition_json,effective_from,effective_to,
        created_by
      ) VALUES (
        '38000000-0000-4000-8000-000000000002','${ids.companyA}','test','overlap.test',
        'COMPANY','{}','2026-02-01T00:00:00Z','2026-04-01T00:00:00Z','${ids.userA}'
      )`),
    ).rejects.toThrow('must not overlap');
  });
});
