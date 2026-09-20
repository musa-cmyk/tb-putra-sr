import { randomUUID } from 'node:crypto';
import type { AppendOutboxEventInput, Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import {
  SKU_UNIT_CREATE_ACTION,
  SKU_UNIT_DEACTIVATE_ACTION,
  SKU_UNIT_SUPERSEDE_ACTION,
  SkuUnitApprovalAdapter,
} from '../../src/modules/reference-master/sku-unit-approval.adapter.js';
import { SkuUnitConversionService } from '../../src/modules/reference-master/sku-unit-conversion.service.js';

const ids = {
  company: '53000000-0000-4000-8000-000000000001',
  otherCompany: '53000000-0000-4000-8000-000000000002',
  maker: '53000000-0000-4000-8000-000000000003',
  checker: '53000000-0000-4000-8000-000000000004',
  makerSession: '53000000-0000-4000-8000-000000000005',
  checkerSession: '53000000-0000-4000-8000-000000000006',
  makerRole: '53000000-0000-4000-8000-000000000007',
  checkerRole: '53000000-0000-4000-8000-000000000008',
  category: '53000000-0000-4000-8000-000000000009',
  product: '53000000-0000-4000-8000-000000000010',
  sku: '53000000-0000-4000-8000-000000000011',
  baseUnit: '53000000-0000-4000-8000-000000000012',
  alternateUnit: '53000000-0000-4000-8000-000000000013',
};

function actor(userId: string, sessionId: string): ActorContext {
  return {
    userId,
    companyId: ids.company,
    sessionId,
    securityEpoch: 1,
    requestId: randomUUID(),
  };
}

class FailingSubjectOutbox extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: AppendOutboxEventInput,
  ): Promise<string> {
    if (input.eventType === 'master.sku_unit.changed') {
      return Promise.reject(new Error('Injected SKU-unit outbox failure'));
    }
    return super.append(transaction, input);
  }
}

describe('F1-A.4 SKU/UOM conversion approval', () => {
  let db: Database;
  let close: () => Promise<void> = () => Promise.resolve();
  let requests: ApprovalRequestService;
  let actions: ApprovalActionService;
  let service: SkuUnitConversionService;
  let registry: ApprovalSubjectAdapterRegistry;
  let access: AccessPolicyService;
  const maker = actor(ids.maker, ids.makerSession);
  const checker = actor(ids.checker, ids.checkerSession);

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'F1A4','F1-A.4 Tenant'),(${ids.otherCompany},'F1A4B','Other Tenant')`.execute(
      db,
    );
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.maker},${ids.company},'conversion-maker','ACTIVE',true,${ids.maker}),
      (${ids.checker},${ids.company},'conversion-checker','ACTIVE',true,${ids.maker})`.execute(db);
    for (const [userId, sessionId] of [
      [ids.maker, ids.makerSession],
      [ids.checker, ids.checkerSession],
    ] as const) {
      await sql`INSERT INTO user_sessions(id,company_id,user_id,status,client_type,auth_time,
        last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by)
        VALUES (${sessionId},${ids.company},${userId},'ACTIVE','OPERATIONS_WEB',now(),now(),
          now()+interval '1 hour',now()+interval '1 day',${'0'.repeat(64)},${ids.maker})`.execute(
        db,
      );
    }
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.makerRole},${ids.company},'CONVERSION_MAKER','Conversion maker',${ids.maker}),
      (${ids.checkerRole},${ids.company},'CONVERSION_CHECKER','Conversion checker',${ids.maker})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES
      (${ids.company},${ids.maker},${ids.makerRole},now()-interval '1 minute',${ids.maker}),
      (${ids.company},${ids.maker},${ids.checkerRole},now()-interval '1 minute',${ids.maker}),
      (${ids.company},${ids.checker},${ids.checkerRole},now()-interval '1 minute',${ids.maker})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.makerRole},id,'ALLOW',${ids.maker} FROM permissions
      WHERE code IN ('master.sku_unit.read','master.sku_unit.create','master.sku_unit.update','master.sku_unit.deactivate')`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.checkerRole},id,'ALLOW',${ids.maker} FROM permissions
      WHERE code IN ('approval.action.create','approval.request.read')`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES
      (${ids.company},${ids.maker},'COMPANY',${ids.company},'ALLOW',${ids.maker}),
      (${ids.company},${ids.checker},'COMPANY',${ids.company},'ALLOW',${ids.maker})`.execute(db);
    await sql`INSERT INTO categories(id,company_id,code,name,created_by)
      VALUES (${ids.category},${ids.company},'F1A4','F1-A.4',${ids.maker})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.baseUnit},${ids.company},'PCS','Piece','COUNT',0,${ids.maker}),
      (${ids.alternateUnit},${ids.company},'BOX','Box','COUNT',0,${ids.maker})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by)
      VALUES (${ids.product},${ids.company},'P-F1A4','Product F1-A.4',${ids.category},${ids.maker})`.execute(
      db,
    );
    await db.transaction().execute(async (trx) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
        VALUES (${ids.sku},${ids.company},${ids.product},'SKU-F1A4',${ids.baseUnit},${ids.maker})`.execute(
        trx,
      );
      await sql`INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,
        effective_from,created_by) VALUES
        (${randomUUID()},${ids.company},${ids.sku},${ids.baseUnit},1.00000000,
          now()-interval '1 day',${ids.maker})`.execute(trx);
    });
    for (const actionCode of [
      SKU_UNIT_CREATE_ACTION,
      SKU_UNIT_SUPERSEDE_ACTION,
      SKU_UNIT_DEACTIVATE_ACTION,
    ]) {
      const policyId = randomUUID();
      await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,
        scope_id,condition_json,effective_from,created_by) VALUES
        (${policyId},${ids.company},'master',${actionCode},'COMPANY',${ids.company},'{}'::jsonb,
          now()-interval '1 day',${ids.maker})`.execute(db);
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,
        approver_role_id,min_approvals,allow_self_approval,created_by) VALUES
        (${randomUUID()},${ids.company},${policyId},1,${ids.checkerRole},1,false,${ids.maker})`.execute(
        db,
      );
    }

    registry = new ApprovalSubjectAdapterRegistry();
    const adapter = new SkuUnitApprovalAdapter(registry);
    adapter.onModuleInit();
    access = new AccessPolicyService(db);
    const idempotency = new IdempotencyService();
    const audit = new AuditService();
    const outbox = new OutboxService();
    requests = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    actions = new ApprovalActionService(db, registry, access, idempotency, audit, outbox);
    service = new SkuUnitConversionService(db, requests);
  }, 30_000);

  afterAll(async () => close());

  it('creates a pending alternate proposal without activating a SKU-unit row and replays idempotently', async () => {
    const effective = new Date(Date.now() + 60 * 60_000).toISOString();
    const input = {
      unit_id: ids.alternateUnit,
      conversion_to_base: '12',
      allow_sales: true,
      allow_purchase: false,
      effective_from: effective,
      expected_version: 1,
    };
    const created = await service.proposeCreate(maker, 'create-alt', ids.sku, input);
    const replay = await service.proposeCreate(maker, 'create-alt', ids.sku, input);
    expect(replay.id).toBe(created.id);
    await expect(
      service.proposeCreate(maker, 'create-alt-conflict', ids.sku, input),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const before = await sql<{ count: number }>`SELECT count(*)::int AS count FROM sku_units
      WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}`.execute(
      db,
    );
    expect(before.rows[0]?.count).toBe(0);
    const inbox = await service.lineage(ids.company, ids.sku);
    expect(inbox.pending).toHaveLength(1);

    const approved = await actions.record(checker, created.id, 'approve-alt', {
      action: 'APPROVE',
      expectedVersion: 1,
      comment: null,
    });
    expect(approved.approval.status).toBe('APPROVED');
    const revision = await sql<{ id: string; revision_no: number; conversion_to_base: string }>`
      SELECT id,revision_no,conversion_to_base FROM sku_units
      WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}
    `.execute(db);
    expect(revision.rows).toHaveLength(1);
    expect(revision.rows[0]).toMatchObject({ revision_no: 1, conversion_to_base: '12.00000000' });
    const evidence = await sql<{ audit_count: number; event_count: number }>`SELECT
      (SELECT count(*)::int FROM audit_logs WHERE company_id=${ids.company}
        AND action='master.sku_unit.create_alternate') AS audit_count,
      (SELECT count(*)::int FROM outbox_events WHERE company_id=${ids.company}
        AND event_type='master.sku_unit.changed') AS event_count`.execute(db);
    expect(evidence.rows[0]).toEqual({ audit_count: 1, event_count: 1 });
  });

  it('leaves the lineage unchanged for RETURN, CANCEL, and EXPIRED outcomes', async () => {
    const current = await sql<{ id: string }>`SELECT id FROM sku_units
      WHERE sku_id=${ids.sku} AND unit_id=${ids.alternateUnit} AND effective_to IS NULL`.execute(
      db,
    );
    const version = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE id=${ids.sku}`.execute(db);
    const effective_from = new Date(Date.now() + 5 * 60 * 60_000).toISOString();
    const returned = await service.proposeDeactivate(
      maker,
      'deactivate-return',
      current.rows[0]!.id,
      {
        effective_from,
        expected_version: version.rows[0]!.version_no,
      },
    );
    await actions.record(checker, returned.id, 'return-deactivate', {
      action: 'RETURN',
      expectedVersion: 1,
      comment: 'Revise the effective time',
    });
    const cancelled = await service.proposeDeactivate(
      maker,
      'deactivate-cancel',
      current.rows[0]!.id,
      {
        effective_from,
        expected_version: version.rows[0]!.version_no,
        supersedes_approval_request_id: returned.id,
      },
    );
    await actions.record(checker, cancelled.id, 'cancel-deactivate', {
      action: 'CANCEL',
      expectedVersion: 1,
    });
    const expiring = await service.proposeDeactivate(
      maker,
      'deactivate-expire',
      current.rows[0]!.id,
      {
        effective_from,
        expected_version: version.rows[0]!.version_no,
      },
    );
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await sql`UPDATE approval_requests SET expires_at=clock_timestamp(),version_no=version_no+1
        WHERE company_id=${ids.company} AND id=${expiring.id}`.execute(trx);
    });
    await expect(
      actions.record(checker, expiring.id, 'expired-deactivate', {
        action: 'APPROVE',
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const state = await sql<{ revisions: number; sku_version: number; status: string }>`SELECT
      (SELECT count(*)::int FROM sku_units WHERE sku_id=${ids.sku}
        AND unit_id=${ids.alternateUnit}) AS revisions,
      (SELECT version_no FROM product_skus WHERE id=${ids.sku}) AS sku_version,
      (SELECT status FROM approval_requests WHERE id=${expiring.id}) AS status`.execute(db);
    expect(state.rows[0]).toEqual({
      revisions: 1,
      sku_version: version.rows[0]!.version_no,
      status: 'EXPIRED',
    });
  });

  it('supersedes immutably and a rejected follow-up leaves the effective lineage unchanged', async () => {
    const current = await sql<{ id: string }>`SELECT id FROM sku_units
      WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}
        AND effective_to IS NULL`.execute(db);
    const firstId = current.rows[0]!.id;
    const version = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE company_id=${ids.company} AND id=${ids.sku}`.execute(db);
    const proposed = await service.proposeSupersede(maker, 'supersede-alt', firstId, {
      conversion_to_base: '10',
      allow_sales: false,
      allow_purchase: true,
      effective_from: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
      effective_to: null,
      expected_version: version.rows[0]!.version_no,
    });
    await actions.record(checker, proposed.id, 'approve-supersede', {
      action: 'APPROVE',
      expectedVersion: 1,
      comment: null,
    });
    const revisions = await sql<{
      id: string;
      revision_no: number;
      supersedes_sku_unit_id: string | null;
      conversion_to_base: string;
    }>`SELECT id,revision_no,supersedes_sku_unit_id,conversion_to_base FROM sku_units
      WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}
      ORDER BY revision_no`.execute(db);
    expect(revisions.rows).toHaveLength(2);
    expect(revisions.rows[1]).toMatchObject({
      revision_no: 2,
      supersedes_sku_unit_id: firstId,
      conversion_to_base: '10.00000000',
    });

    const skuVersion = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE id=${ids.sku}`.execute(db);
    const rejection = await service.proposeDeactivate(
      maker,
      'deactivate-reject',
      revisions.rows[1]!.id,
      {
        effective_from: new Date(Date.now() + 3 * 60 * 60_000).toISOString(),
        expected_version: skuVersion.rows[0]!.version_no,
      },
    );
    await actions.record(checker, rejection.id, 'reject-deactivate', {
      action: 'REJECT',
      expectedVersion: 1,
      comment: 'Keep the conversion active',
    });
    const afterReject = await sql<{ count: number }>`SELECT count(*)::int AS count FROM sku_units
      WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}`.execute(
      db,
    );
    expect(afterReject.rows[0]?.count).toBe(2);
  });

  it('rolls back revision, approval action, audit, outbox, and idempotency when domain evidence fails', async () => {
    const current = await sql<{ id: string }>`SELECT id FROM sku_units
      WHERE sku_id=${ids.sku} AND unit_id=${ids.alternateUnit} AND effective_to IS NULL`.execute(
      db,
    );
    const version = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE id=${ids.sku}`.execute(db);
    const request = await service.proposeSupersede(maker, 'rollback-request', current.rows[0]!.id, {
      conversion_to_base: '8',
      allow_sales: true,
      allow_purchase: true,
      effective_from: new Date(Date.now() + 6 * 60 * 60_000).toISOString(),
      expected_version: version.rows[0]!.version_no,
    });
    const failing = new ApprovalActionService(
      db,
      registry,
      access,
      new IdempotencyService(),
      new AuditService(),
      new FailingSubjectOutbox(),
    );
    await expect(
      failing.record(checker, request.id, 'rollback-approve', {
        action: 'APPROVE',
        expectedVersion: 1,
      }),
    ).rejects.toThrow('Injected SKU-unit outbox failure');
    const state = await sql<{ revisions: number; actions: number; status: string }>`SELECT
      (SELECT count(*)::int FROM sku_units WHERE sku_id=${ids.sku}
        AND unit_id=${ids.alternateUnit}) AS revisions,
      (SELECT count(*)::int FROM approval_actions WHERE approval_request_id=${request.id}) AS actions,
      (SELECT status FROM approval_requests WHERE id=${request.id}) AS status`.execute(db);
    expect(state.rows[0]).toEqual({ revisions: 2, actions: 0, status: 'PENDING' });
    await actions.record(checker, request.id, 'rollback-reject', {
      action: 'REJECT',
      expectedVersion: 1,
      comment: 'Close failed test request',
    });
  });

  it('enforces cross-company isolation and explicit DENY for proposal creation', async () => {
    const otherUser = randomUUID();
    const otherUnit = randomUUID();
    const localUnit = randomUUID();
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${otherUser},${ids.otherCompany},'other-unit-owner','ACTIVE',true,${otherUser})`.execute(db);
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${otherUnit},${ids.otherCompany},'CROSS','Cross tenant','COUNT',0,${otherUser}),
      (${localUnit},${ids.company},'PAL','Pallet','COUNT',0,${ids.maker})`.execute(db);
    const version = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE id=${ids.sku}`.execute(db);
    const proposal = {
      conversion_to_base: '48',
      allow_sales: true,
      allow_purchase: true,
      effective_from: new Date(Date.now() + 7 * 60 * 60_000).toISOString(),
      expected_version: version.rows[0]!.version_no,
    };
    await expect(
      service.proposeCreate(maker, 'cross-company-unit', ids.sku, {
        ...proposal,
        unit_id: otherUnit,
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });

    const denyRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${denyRole},${ids.company},'CONVERSION_DENY','Conversion deny',${ids.maker})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES
      (${ids.company},${ids.maker},${denyRole},now()-interval '1 minute',${ids.maker})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${denyRole},id,'DENY',${ids.maker} FROM permissions
      WHERE code='master.sku_unit.create'`.execute(db);
    await expect(
      service.proposeCreate(maker, 'deny-create-unit', ids.sku, {
        ...proposal,
        unit_id: localUnit,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await sql`UPDATE user_roles SET effective_to=now()-interval '1 second'
      WHERE company_id=${ids.company} AND user_id=${ids.maker} AND role_id=${denyRole}`.execute(db);
  });

  it('rejects base-unit, non-positive, stale, and self-approved proposals without partial activation', async () => {
    const version = await sql<{ version_no: number }>`SELECT version_no FROM product_skus
      WHERE id=${ids.sku}`.execute(db);
    const effective_from = new Date(Date.now() + 4 * 60 * 60_000).toISOString();
    await expect(
      service.proposeCreate(maker, 'base-reject', ids.sku, {
        unit_id: ids.baseUnit,
        conversion_to_base: '2',
        allow_sales: true,
        allow_purchase: true,
        effective_from,
        expected_version: version.rows[0]!.version_no,
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(
      service.proposeCreate(maker, 'factor-reject', ids.sku, {
        unit_id: randomUUID(),
        conversion_to_base: '0',
        allow_sales: true,
        allow_purchase: true,
        effective_from,
        expected_version: version.rows[0]!.version_no,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.proposeCreate(maker, 'stale-reject', ids.sku, {
        unit_id: randomUUID(),
        conversion_to_base: '2',
        allow_sales: true,
        allow_purchase: true,
        effective_from,
        expected_version: 1,
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const current = await sql<{ id: string }>`SELECT id FROM sku_units
      WHERE sku_id=${ids.sku} AND unit_id=${ids.alternateUnit} AND effective_to IS NULL`.execute(
      db,
    );
    const selfRequest = await service.proposeDeactivate(
      maker,
      'self-request',
      current.rows[0]!.id,
      {
        effective_from,
        expected_version: version.rows[0]!.version_no,
      },
    );
    await expect(
      actions.record(maker, selfRequest.id, 'self-approve', {
        action: 'APPROVE',
        expectedVersion: 1,
        comment: null,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await actions.record(checker, selfRequest.id, 'checker-deactivate', {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const deactivated = await sql<{
      revision_no: number;
      active: boolean;
      supersedes: string | null;
    }>`
      SELECT revision_no,active,supersedes_sku_unit_id AS supersedes FROM sku_units
      WHERE sku_id=${ids.sku} AND unit_id=${ids.alternateUnit}
      ORDER BY revision_no DESC LIMIT 1`.execute(db);
    expect(deactivated.rows[0]).toMatchObject({ revision_no: 3, active: false });
    expect(deactivated.rows[0]?.supersedes).toBe(current.rows[0]!.id);
  });
});
