import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockOpnameApprovalAdapter } from '../../src/modules/inventory/stock-opname-approval.adapter.js';
import {
  StockOpnameService,
  type StockOpnameResult,
} from '../../src/modules/inventory/stock-opname.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

class FailingOutbox extends OutboxService {
  override append(
    _transaction: Transaction<DatabaseSchema>,
    _input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void _transaction;
    void _input;
    return Promise.reject(new Error('injected opname outbox failure'));
  }
}

class FailingAudit extends AuditService {
  override append(
    _transaction: Transaction<DatabaseSchema>,
    _input: Parameters<AuditService['append']>[1],
  ): Promise<string> {
    void _transaction;
    void _input;
    return Promise.reject(new Error('injected opname audit failure'));
  }
}

class FailingIdempotency extends IdempotencyService {
  override complete(
    _transaction: Transaction<DatabaseSchema>,
    _input: Parameters<IdempotencyService['complete']>[1],
  ): Promise<void> {
    void _transaction;
    void _input;
    return Promise.reject(new Error('injected opname idempotency failure'));
  }
}

const ids = {
  company: '67000000-0000-4000-8000-000000000001',
  otherCompany: '67000000-0000-4000-8000-000000000002',
  user: '67000000-0000-4000-8000-000000000003',
  otherUser: '67000000-0000-4000-8000-000000000004',
  branch: '67000000-0000-4000-8000-000000000005',
  otherBranch: '67000000-0000-4000-8000-000000000006',
  warehouse: '67000000-0000-4000-8000-000000000007',
  otherWarehouse: '67000000-0000-4000-8000-000000000008',
  location: '67000000-0000-4000-8000-000000000009',
  otherLocation: '67000000-0000-4000-8000-000000000010',
  category: '67000000-0000-4000-8000-000000000011',
  otherCategory: '67000000-0000-4000-8000-000000000012',
  unit: '67000000-0000-4000-8000-000000000013',
  otherUnit: '67000000-0000-4000-8000-000000000014',
  role: '67000000-0000-4000-8000-000000000015',
  approverRole: '67000000-0000-4000-8000-000000000016',
  policy: '67000000-0000-4000-8000-000000000017',
  reason: '67000000-0000-4000-8000-000000000018',
  products: [
    '67000000-0000-4000-8000-000000000020',
    '67000000-0000-4000-8000-000000000021',
    '67000000-0000-4000-8000-000000000022',
  ],
  skus: [
    '67000000-0000-4000-8000-000000000030',
    '67000000-0000-4000-8000-000000000031',
    '67000000-0000-4000-8000-000000000032',
  ],
  skuUnits: [
    '67000000-0000-4000-8000-000000000040',
    '67000000-0000-4000-8000-000000000041',
    '67000000-0000-4000-8000-000000000042',
  ],
} as const;

describe('F2-A.4 stock opname workflow', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: StockOpnameService;
  let adapter: StockOpnameApprovalAdapter;
  let posting: InventoryPostingService;
  let access: AccessPolicyService;
  let approvals: ApprovalRequestService;
  let audit: AuditService;
  let idempotency: IdempotencyService;
  let outbox: OutboxService;
  const actor: ActorContext = {
    companyId: ids.company,
    userId: ids.user,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    access = new AccessPolicyService(db);
    audit = new AuditService();
    idempotency = new IdempotencyService();
    outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    posting = new InventoryPostingService(db, audit, idempotency, outbox);
    adapter = new StockOpnameApprovalAdapter(registry);
    adapter.onModuleInit();
    service = new StockOpnameService(db, access, approvals, posting, audit, idempotency, outbox);

    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'OPN','Opname Tenant'),(${ids.otherCompany},'OPN2','Other Tenant')`.execute(
      db,
    );
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'counter','ACTIVE',true,${ids.user}),
      (${ids.otherUser},${ids.otherCompany},'other','ACTIVE',true,${ids.otherUser})`.execute(db);
    await sql`INSERT INTO user_sessions(
      id,company_id,user_id,client_type,status,auth_time,last_seen_at,idle_expires_at,
      absolute_expires_at,security_epoch,csrf_token_hash,created_by
    ) VALUES (
      ${actor.sessionId},${ids.company},${ids.user},'OPERATIONS_WEB','ACTIVE',now(),now(),
      now()+interval '1 hour',now()+interval '1 day',1,${'a'.repeat(64)},${ids.user}
    )`.execute(db);
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
      (${ids.branch},${ids.company},'MAIN','Main','{}',${ids.user}),
      (${ids.otherBranch},${ids.otherCompany},'OTHER','Other','{}',${ids.otherUser})`.execute(db);
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
      (${ids.warehouse},${ids.company},${ids.branch},'MAIN','Main','{}',${ids.user}),
      (${ids.otherWarehouse},${ids.otherCompany},${ids.otherBranch},'OTHER','Other','{}',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO stock_locations(
      id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
    ) VALUES
      (${ids.location},${ids.company},${ids.branch},${ids.warehouse},'WAREHOUSE','MAIN','Main',true,${ids.user}),
      (${ids.otherLocation},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouse},'WAREHOUSE','OTHER','Other',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.company},'CAT','Category',${ids.user}),
      (${ids.otherCategory},${ids.otherCompany},'CAT','Other Category',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.unit},${ids.company},'PCS','Piece','COUNT',4,${ids.user}),
      (${ids.otherUnit},${ids.otherCompany},'PCS','Piece','COUNT',4,${ids.otherUser})`.execute(db);
    await db.transaction().execute(async (transaction) => {
      for (const index of [0, 1, 2]) {
        await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
          (${ids.products[index]!},${ids.company},${`P${index}`},${`Product ${index}`},${ids.category},${ids.user})`.execute(
          transaction,
        );
        await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES
          (${ids.skus[index]!},${ids.company},${ids.products[index]!},${`SKU-${index}`},${ids.unit},${ids.user})`.execute(
          transaction,
        );
        await sql`INSERT INTO sku_units(
          id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
        ) VALUES (${ids.skuUnits[index]!},${ids.company},${ids.skus[index]!},${ids.unit},1,'2026-01-01Z',${ids.user})`.execute(
          transaction,
        );
      }
    });
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
      (${ids.reason},${ids.company},'INVENTORY','OPNAME','Opname',${ids.user})`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.role},${ids.company},'COUNTER','Counter',${ids.user}),
      (${ids.approverRole},${ids.company},'OPNAME_APPROVER','Approver',${ids.user})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.role},'2026-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.role},id,'ALLOW',${ids.user} FROM permissions
      WHERE code LIKE 'inventory.opname.%'`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${ids.company},${ids.user},'WAREHOUSE',${ids.warehouse},'ALLOW',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policies(
      id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
    ) VALUES (${ids.policy},${ids.company},'inventory','inventory.opname.post','WAREHOUSE',
      ${ids.warehouse},'{}','2026-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO approval_policy_steps(
      id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,
      allow_self_approval,created_by
    ) VALUES (${randomUUID()},${ids.company},${ids.policy},1,${ids.approverRole},1,false,${ids.user})`.execute(
      db,
    );
    for (const [index, quantity] of ['10', '5'].entries()) {
      await posting.post(actor, `opname-seed-${index}`, {
        posting_type: 'PURCHASE_RECEIPT',
        movement_type: 'PURCHASE_RECEIPT',
        stock_location_id: ids.location,
        sku_id: ids.skus[index]!,
        quantity,
        occurred_at: '2026-09-21T00:00:00Z',
        reference_type: 'PURCHASE_RECEIPT',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
      });
    }
  }, 60_000);

  afterAll(async () => close());

  const scope = (indices = [0, 1, 2]) => ({
    warehouse_id: ids.warehouse,
    reason_code_id: ids.reason,
    notes: 'Physical count',
    lines: indices.map((index) => ({
      sku_id: ids.skus[index]!,
      stock_location_id: ids.location,
    })),
  });

  async function count(
    opname: StockOpnameResult,
    values: string[],
    key = randomUUID(),
  ): Promise<StockOpnameResult> {
    return service.updateCounts(actor, key, opname.id, opname.version_no, {
      lines: opname.lines.map((line, index) => ({
        line_id: line.id as string,
        counted_qty_base: values[index]!,
      })),
    });
  }

  async function approve(opname: StockOpnameResult): Promise<StockOpnameResult> {
    await db.transaction().execute(async (transaction) => {
      const request = await sql<{ proposed_payload_json: JsonValue }>`SELECT proposed_payload_json
        FROM approval_requests WHERE company_id=${ids.company} AND id=${opname.approval_request_id}`.execute(
        transaction,
      );
      const context = {
        transaction,
        actor,
        actionCode: 'inventory.opname.post',
        subjectId: opname.id,
        subject: (await adapter.readSubject(transaction, {
          actor,
          subjectId: opname.id,
          actionCode: 'inventory.opname.post',
        }))!,
      };
      await adapter.acquireSubjectLock(context);
      const activation = await adapter.activateApprovedProposal(
        context,
        request.rows[0]!.proposed_payload_json,
        1,
      );
      await outbox.append(transaction, {
        companyId: ids.company,
        aggregateType: activation.event.aggregateType,
        aggregateId: activation.event.aggregateId,
        eventType: activation.event.eventType,
        requestId: actor.requestId,
        payload: activation.event.payload,
      });
      await sql`UPDATE approval_requests SET status='APPROVED',decision_at=now(),
        current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
        WHERE company_id=${ids.company} AND id=${opname.approval_request_id}`.execute(transaction);
    });
    return service.detail(actor, opname.id);
  }

  it('creates immutable snapshots and records exact recounts without stock effects', async () => {
    const created = await service.create(actor, 'opname-create', scope());
    expect(created).toMatchObject({ status: 'DRAFT', version_no: 1 });
    expect(created.lines.map((line) => line.system_qty_base)).toEqual([
      '10.0000',
      '5.0000',
      '0.0000',
    ]);
    const counted = await count(created, ['12.2500', '3', '0']);
    expect(counted).toMatchObject({ status: 'COUNTING', version_no: 2 });
    expect(counted.lines.map((line) => line.variance_qty_base)).toEqual([
      '2.2500',
      '-2.0000',
      '0.0000',
    ]);
    const recounted = await count(counted, ['12', '3.5000', '0']);
    expect(recounted).toMatchObject({ status: 'COUNTING', version_no: 3 });
    await expect(count(created, ['1.00000', '3', '0'])).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    await expect(
      service.updateCounts(actor, randomUUID(), recounted.id, recounted.version_no, {
        lines: [{ line_id: recounted.lines[0]!.id as string, counted_qty_base: '1.00000' }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const effects = await sql<{ count: number }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_OPNAME' AND reference_id=${created.id}`.execute(db);
    expect(effects.rows[0]?.count).toBe(0);
  });

  it('submits, approves without stock effect, and posts positive/negative variance atomically', async () => {
    const draft = await service.create(actor, 'opname-post-create', scope());
    const counted = await count(draft, ['12', '3', '0'], 'opname-post-count');
    const submitted = await service.review(
      actor,
      'opname-post-review',
      draft.id,
      counted.version_no,
    );
    expect(submitted).toMatchObject({ status: 'PENDING_APPROVAL', approval_status: 'PENDING' });
    const approved = await approve(submitted);
    expect(approved).toMatchObject({ status: 'APPROVED', version_no: 4 });
    const beforePost = await sql<{ ledger: number; approved: number }>`SELECT
      (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_OPNAME'
        AND reference_id=${draft.id}) AS ledger,
      (SELECT count(*)::int FROM outbox_events WHERE event_type='inventory.opname.approved'
        AND aggregate_id=${draft.id}) AS approved`.execute(db);
    expect(beforePost.rows[0]).toEqual({ ledger: 0, approved: 1 });
    // Waktu tetap bergerak ketika batch disusun: semua baris wajib memakai
    // satu header meskipun jam melintasi batas milidetik pada tiap pembacaan.
    const BaseDate = Date;
    let advancingMillis = BaseDate.now();
    class AdvancingDate extends BaseDate {
      constructor(value?: string | number) {
        super(arguments.length === 0 ? advancingMillis++ : value!);
      }
      static override now() {
        return advancingMillis++;
      }
    }
    const posted = await (async () => {
      vi.stubGlobal('Date', AdvancingDate);
      try {
        return await service.post(actor, 'opname-post', draft.id, approved.version_no);
      } finally {
        vi.unstubAllGlobals();
      }
    })();
    expect(posted).toMatchObject({ status: 'POSTED', version_no: 5 });
    expect(posted.lines.filter((line) => line.inventory_ledger_id !== null)).toHaveLength(2);
    const evidence = await sql<{ ledger: number; posted: number; one: string; two: string }>`SELECT
      (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_OPNAME'
        AND reference_id=${draft.id}) AS ledger,
      (SELECT count(*)::int FROM outbox_events WHERE event_type='inventory.opname_posted'
        AND aggregate_id=${draft.id}) AS posted,
      (SELECT qty_balance::text FROM stock_balances WHERE company_id=${ids.company}
        AND sku_id=${ids.skus[0]} AND stock_location_id=${ids.location}) AS one,
      (SELECT qty_balance::text FROM stock_balances WHERE company_id=${ids.company}
        AND sku_id=${ids.skus[1]} AND stock_location_id=${ids.location}) AS two`.execute(db);
    expect(evidence.rows[0]).toEqual({ ledger: 2, posted: 1, one: '12.0000', two: '3.0000' });
    expect(await service.post(actor, 'opname-post', draft.id, approved.version_no)).toEqual(posted);
    await expect(count(posted, ['1', '1', '1'])).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });

  it('fails closed on post-snapshot drift without partial variance posting', async () => {
    const draft = await service.create(actor, 'opname-drift-create', scope([0]));
    const reviewed = await service.review(
      actor,
      'opname-drift-review',
      draft.id,
      (await count(draft, ['13'], 'opname-drift-count')).version_no,
    );
    const approved = await approve(reviewed);
    await posting.post(actor, 'opname-drift-movement', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.location,
      sku_id: ids.skus[0],
      quantity: '1',
      occurred_at: new Date().toISOString(),
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
    await expect(
      service.post(actor, 'opname-drift-post', draft.id, approved.version_no),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const state = await service.detail(actor, draft.id);
    expect(state.status).toBe('APPROVED');
    const evidence = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_OPNAME' AND reference_id=${draft.id}`.execute(db);
    expect(evidence.rows[0]?.count).toBe(0);
  });

  it('enforces warehouse freeze and releases it on domain cancellation', async () => {
    const frozen = await service.create(actor, 'opname-freeze-create', {
      ...scope([2]),
      freeze_movement: true,
    });
    await expect(
      posting.post(actor, 'opname-freeze-blocked', {
        posting_type: 'PURCHASE_RECEIPT',
        movement_type: 'PURCHASE_RECEIPT',
        stock_location_id: ids.location,
        sku_id: ids.skus[2],
        quantity: '1',
        occurred_at: new Date().toISOString(),
        reference_type: 'PURCHASE_RECEIPT',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const cancelled = await service.cancel(
      actor,
      'opname-freeze-cancel',
      frozen.id,
      frozen.version_no,
    );
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('keeps terminal non-approval separate and permits explicit cancellation with zero stock effect', async () => {
    const draft = await service.create(actor, 'opname-reject-create', scope([2]));
    const counted = await count(draft, ['0'], 'opname-reject-count');
    const submitted = await service.review(
      actor,
      'opname-reject-review',
      draft.id,
      counted.version_no,
    );
    await sql`UPDATE approval_requests SET status='REJECTED',decision_at=now(),
      current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${submitted.approval_request_id}`.execute(db);
    const rejected = await service.detail(actor, draft.id);
    expect(rejected).toMatchObject({
      status: 'PENDING_APPROVAL',
      approval_status: 'REJECTED',
      effective_workflow_label: 'REJECTED',
      version_no: submitted.version_no,
    });
    const cancelled = await service.cancel(
      actor,
      'opname-reject-cancel',
      draft.id,
      rejected.version_no,
    );
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('keeps a rejected approval separate while allowing recount and superseding resubmission', async () => {
    const draft = await service.create(actor, 'opname-resubmit-create', scope([2]));
    const counted = await count(draft, ['0'], 'opname-resubmit-count');
    const submitted = await service.review(
      actor,
      'opname-resubmit-review',
      draft.id,
      counted.version_no,
    );
    await sql`UPDATE approval_requests SET status='RETURNED',decision_at=now(),
      current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${submitted.approval_request_id}`.execute(db);
    const recounted = await count(submitted, ['1'], 'opname-resubmit-recount');
    expect(recounted).toMatchObject({
      status: 'PENDING_APPROVAL',
      approval_status: 'RETURNED',
      version_no: submitted.version_no + 1,
    });
    const resubmitted = await service.review(
      actor,
      'opname-resubmit-second-review',
      draft.id,
      recounted.version_no,
    );
    expect(resubmitted).toMatchObject({
      status: 'PENDING_APPROVAL',
      approval_status: 'PENDING',
      version_no: recounted.version_no + 1,
    });
    expect(resubmitted.approval_request_id).not.toBe(submitted.approval_request_id);
    const replacement = await sql<{ supersedes: string | null }>`SELECT
      supersedes_approval_request_id AS supersedes FROM approval_requests
      WHERE company_id=${ids.company} AND id=${resubmitted.approval_request_id}`.execute(db);
    expect(replacement.rows[0]?.supersedes).toBe(submitted.approval_request_id);
    const ledger = await sql<{ count: number }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_OPNAME' AND reference_id=${draft.id}`.execute(db);
    expect(ledger.rows[0]?.count).toBe(0);
  });

  it.each(['CANCELLED', 'EXPIRED'] as const)(
    'keeps approval %s terminal with no subject or stock effect',
    async (approvalStatus) => {
      const suffix = approvalStatus.toLowerCase();
      const draft = await service.create(actor, `opname-${suffix}-create`, scope([2]));
      const counted = await count(draft, ['0'], `opname-${suffix}-count`);
      const submitted = await service.review(
        actor,
        `opname-${suffix}-review`,
        draft.id,
        counted.version_no,
      );
      await sql`UPDATE approval_requests SET status=${approvalStatus},decision_at=now(),
        current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
        WHERE company_id=${ids.company} AND id=${submitted.approval_request_id}`.execute(db);
      expect(await service.detail(actor, draft.id)).toMatchObject({
        status: 'PENDING_APPROVAL',
        approval_status: approvalStatus,
        effective_workflow_label: approvalStatus,
      });
      const ledger = await sql<{ count: number }>`SELECT count(*)::int AS count
        FROM inventory_ledger WHERE reference_type='STOCK_OPNAME' AND reference_id=${draft.id}`.execute(
        db,
      );
      expect(ledger.rows[0]?.count).toBe(0);
    },
  );

  it('rolls back post status and ledger when outbox append fails', async () => {
    const draft = await service.create(actor, 'opname-rollback-create', scope([2]));
    const counted = await count(draft, ['1'], 'opname-rollback-count');
    const approved = await approve(
      await service.review(actor, 'opname-rollback-review', draft.id, counted.version_no),
    );
    const failingOutbox = new FailingOutbox();
    const failingPosting = new InventoryPostingService(db, audit, idempotency, failingOutbox);
    const failingService = new StockOpnameService(
      db,
      access,
      approvals,
      failingPosting,
      audit,
      idempotency,
      failingOutbox,
    );
    await expect(
      failingService.post(actor, 'opname-rollback-post', draft.id, approved.version_no),
    ).rejects.toThrow('injected opname outbox failure');
    expect(await service.detail(actor, draft.id)).toMatchObject({
      status: 'APPROVED',
      version_no: approved.version_no,
    });
    const ledger = await sql<{ count: number }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_OPNAME' AND reference_id=${draft.id}`.execute(db);
    expect(ledger.rows[0]?.count).toBe(0);
  });

  it.each([
    {
      label: 'audit',
      failure: 'injected opname audit failure',
      make: () => {
        const failingAudit = new FailingAudit();
        return new StockOpnameService(
          db,
          access,
          approvals,
          new InventoryPostingService(db, failingAudit, idempotency, outbox),
          failingAudit,
          idempotency,
          outbox,
        );
      },
    },
    {
      label: 'idempotency',
      failure: 'injected opname idempotency failure',
      make: () => {
        const failingIdempotency = new FailingIdempotency();
        return new StockOpnameService(
          db,
          access,
          approvals,
          new InventoryPostingService(db, audit, failingIdempotency, outbox),
          audit,
          failingIdempotency,
          outbox,
        );
      },
    },
  ])(
    'rolls back post status and ledger when $label persistence fails',
    async ({ failure, make }) => {
      const suffix = failure.includes('audit') ? 'audit' : 'idempotency';
      const draft = await service.create(actor, `opname-${suffix}-rollback-create`, scope([2]));
      const counted = await count(draft, ['1'], `opname-${suffix}-rollback-count`);
      const approved = await approve(
        await service.review(
          actor,
          `opname-${suffix}-rollback-review`,
          draft.id,
          counted.version_no,
        ),
      );
      await expect(
        make().post(actor, `opname-${suffix}-rollback-post`, draft.id, approved.version_no),
      ).rejects.toThrow(failure);
      expect(await service.detail(actor, draft.id)).toMatchObject({
        status: 'APPROVED',
        version_no: approved.version_no,
      });
      const ledger = await sql<{
        count: number;
      }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_OPNAME' AND reference_id=${draft.id}`.execute(db);
      expect(ledger.rows[0]?.count).toBe(0);
    },
  );

  it('enforces company isolation and DENY-wins', async () => {
    await expect(
      service.create(actor, 'opname-wrong-warehouse', {
        warehouse_id: ids.otherWarehouse,
        reason_code_id: ids.reason,
        lines: [{ sku_id: ids.skus[0], stock_location_id: ids.otherLocation }],
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    const denyRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${denyRole},${ids.company},'OPNAME_DENY','Deny',${ids.user})`.execute(db);
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${denyRole},'2026-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${denyRole},id,'DENY',${ids.user} FROM permissions
      WHERE code='inventory.opname.create'`.execute(db);
    expect(await access.hasPermission(actor, 'inventory.opname.create')).toBe(false);
    await expect(service.create(actor, 'opname-denied', scope([2]))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
