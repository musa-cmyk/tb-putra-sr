import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockAdjustmentApprovalAdapter } from '../../src/modules/inventory/stock-adjustment-approval.adapter.js';
import {
  StockAdjustmentService,
  type StockAdjustmentCreateInput,
  type StockAdjustmentResult,
} from '../../src/modules/inventory/stock-adjustment.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

class FailingAuditService extends AuditService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<AuditService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected adjustment audit failure'));
  }
}

class FailingOutboxService extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected adjustment outbox failure'));
  }
}

class FailingIdempotencyService extends IdempotencyService {
  override complete(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<IdempotencyService['complete']>[1],
  ): Promise<void> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected adjustment idempotency failure'));
  }
}

const ids = {
  company: '66000000-0000-4000-8000-000000000001',
  otherCompany: '66000000-0000-4000-8000-000000000002',
  user: '66000000-0000-4000-8000-000000000003',
  otherUser: '66000000-0000-4000-8000-000000000004',
  branch: '66000000-0000-4000-8000-000000000005',
  otherBranch: '66000000-0000-4000-8000-000000000006',
  warehouse: '66000000-0000-4000-8000-000000000007',
  otherWarehouse: '66000000-0000-4000-8000-000000000008',
  location: '66000000-0000-4000-8000-000000000009',
  otherLocation: '66000000-0000-4000-8000-000000000010',
  category: '66000000-0000-4000-8000-000000000011',
  otherCategory: '66000000-0000-4000-8000-000000000012',
  unit: '66000000-0000-4000-8000-000000000013',
  otherUnit: '66000000-0000-4000-8000-000000000014',
  product: '66000000-0000-4000-8000-000000000015',
  productTwo: '66000000-0000-4000-8000-000000000016',
  otherProduct: '66000000-0000-4000-8000-000000000017',
  sku: '66000000-0000-4000-8000-000000000018',
  skuTwo: '66000000-0000-4000-8000-000000000019',
  otherSku: '66000000-0000-4000-8000-000000000020',
  skuUnit: '66000000-0000-4000-8000-000000000021',
  skuUnitTwo: '66000000-0000-4000-8000-000000000022',
  otherSkuUnit: '66000000-0000-4000-8000-000000000023',
  reason: '66000000-0000-4000-8000-000000000024',
  role: '66000000-0000-4000-8000-000000000025',
  approverRole: '66000000-0000-4000-8000-000000000026',
  policy: '66000000-0000-4000-8000-000000000027',
  policyStep: '66000000-0000-4000-8000-000000000028',
} as const;

describe('F2-A.3 stock adjustment workflow', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: StockAdjustmentService;
  let adapter: StockAdjustmentApprovalAdapter;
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

  const input = (
    overrides: Partial<StockAdjustmentCreateInput> = {},
  ): StockAdjustmentCreateInput => ({
    warehouse_id: ids.warehouse,
    adjustment_type: 'MANUAL',
    reason_code_id: ids.reason,
    notes: 'Cycle correction',
    lines: [
      {
        sku_id: ids.sku,
        stock_location_id: ids.location,
        sku_unit_id: ids.skuUnit,
        quantity_delta: '2.5000',
      },
    ],
    ...overrides,
  });

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    access = new AccessPolicyService(db);
    audit = new AuditService();
    idempotency = new IdempotencyService();
    outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    const posting = new InventoryPostingService(db, audit, idempotency, outbox);
    adapter = new StockAdjustmentApprovalAdapter(registry);
    adapter.onModuleInit();
    service = new StockAdjustmentService(
      db,
      access,
      approvals,
      posting,
      audit,
      idempotency,
      outbox,
    );

    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'ADJ','Adjustment Tenant'),
      (${ids.otherCompany},'ADJ-OTHER','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'adjuster','ACTIVE',true,${ids.user}),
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
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.company},'CAT','Category',${ids.user}),
      (${ids.otherCategory},${ids.otherCompany},'CAT','Other Category',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.unit},${ids.company},'PCS','Piece','COUNT',4,${ids.user}),
      (${ids.otherUnit},${ids.otherCompany},'PCS','Piece','COUNT',4,${ids.otherUser})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
      (${ids.product},${ids.company},'P1','Product 1',${ids.category},${ids.user}),
      (${ids.productTwo},${ids.company},'P2','Product 2',${ids.category},${ids.user}),
      (${ids.otherProduct},${ids.otherCompany},'P1','Other Product',${ids.otherCategory},${ids.otherUser})`.execute(
      db,
    );
    await db.transaction().execute(async (transaction) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES
        (${ids.sku},${ids.company},${ids.product},'SKU-1',${ids.unit},${ids.user}),
        (${ids.skuTwo},${ids.company},${ids.productTwo},'SKU-2',${ids.unit},${ids.user}),
        (${ids.otherSku},${ids.otherCompany},${ids.otherProduct},'SKU-1',${ids.otherUnit},${ids.otherUser})`.execute(
        transaction,
      );
      await sql`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES
        (${ids.skuUnit},${ids.company},${ids.sku},${ids.unit},1,'2026-01-01Z',${ids.user}),
        (${ids.skuUnitTwo},${ids.company},${ids.skuTwo},${ids.unit},1,'2026-01-01Z',${ids.user}),
        (${ids.otherSkuUnit},${ids.otherCompany},${ids.otherSku},${ids.otherUnit},1,'2026-01-01Z',${ids.otherUser})`.execute(
        transaction,
      );
    });
    await sql`INSERT INTO stock_locations(
      id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
    ) VALUES
      (${ids.location},${ids.company},${ids.branch},${ids.warehouse},'WAREHOUSE','MAIN','Main',true,${ids.user}),
      (${ids.otherLocation},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouse},'WAREHOUSE','MAIN','Other',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
      (${ids.reason},${ids.company},'INVENTORY','CORRECTION','Correction',${ids.user})`.execute(db);
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES
      (${ids.role},${ids.company},'ADJUSTER','Adjuster',${ids.user}),
      (${ids.approverRole},${ids.company},'ADJ_APPROVER','Adjustment Approver',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${ids.role},'2026-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.role},id,'ALLOW',${ids.user} FROM permissions
      WHERE code LIKE 'inventory.adjustment.%'`.execute(db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${ids.company},${ids.user},'WAREHOUSE',${ids.warehouse},'ALLOW',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policies(
      id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
    ) VALUES (
      ${ids.policy},${ids.company},'inventory','inventory.adjustment.post','WAREHOUSE',
      ${ids.warehouse},'{}','2026-01-01Z',${ids.user}
    )`.execute(db);
    await sql`INSERT INTO approval_policy_steps(
      id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,
      allow_self_approval,created_by
    ) VALUES (
      ${ids.policyStep},${ids.company},${ids.policy},1,${ids.approverRole},1,false,${ids.user}
    )`.execute(db);
    await posting.post(actor, 'seed-stock-two', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.location,
      sku_id: ids.skuTwo,
      quantity: '10',
      occurred_at: '2026-09-20T00:00:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
  }, 60_000);

  afterAll(async () => close());

  async function approve(adjustment: StockAdjustmentResult): Promise<StockAdjustmentResult> {
    await db.transaction().execute(async (transaction) => {
      const request = await sql<{
        id: string;
        proposed_payload_json: JsonValue;
      }>`SELECT id,proposed_payload_json FROM approval_requests
        WHERE company_id=${ids.company} AND id=${adjustment.approval_request_id}`.execute(
        transaction,
      );
      const context = {
        transaction,
        actor,
        actionCode: 'inventory.adjustment.post',
        subjectId: adjustment.id,
        subject: (await adapter.readSubject(transaction, {
          actor,
          subjectId: adjustment.id,
          actionCode: 'inventory.adjustment.post',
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
        WHERE company_id=${ids.company} AND id=${request.rows[0]!.id}`.execute(transaction);
    });
    return service.detail(actor, adjustment.id);
  }

  async function completeApprovalWithoutSubjectMutation(
    adjustment: StockAdjustmentResult,
    status: 'REJECTED' | 'RETURNED' | 'CANCELLED' | 'EXPIRED',
  ): Promise<StockAdjustmentResult> {
    await sql`UPDATE approval_requests SET status=${status},decision_at=now(),
      current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user}
      WHERE company_id=${ids.company} AND id=${adjustment.approval_request_id}`.execute(db);
    return service.detail(actor, adjustment.id);
  }

  it('creates and updates exact draft lines without moving stock', async () => {
    const created = await service.create(actor, 'adjustment-create', input());
    expect(created).toMatchObject({ status: 'DRAFT', version_no: 1 });
    expect(created.lines[0]).toMatchObject({
      quantity_delta: '2.5000',
      qty_delta_base: '2.5000',
      inventory_posting_id: null,
    });
    const movement = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_ADJUSTMENT' AND reference_id=${created.id}`.execute(db);
    expect(movement.rows[0]?.count).toBe(0);
    const updated = await service.update(actor, 'adjustment-update', created.id, 1, {
      notes: 'Updated draft',
      lines: input().lines,
    });
    expect(updated).toMatchObject({ status: 'DRAFT', version_no: 2, notes: 'Updated draft' });
    await expect(
      service.update(actor, 'adjustment-stale', created.id, 1, { notes: 'Stale' }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('rejects duplicate dimensions and cross-company references', async () => {
    await expect(
      service.create(
        actor,
        'adjustment-duplicate-lines',
        input({ lines: [input().lines[0]!, input().lines[0]!] }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.create(
        actor,
        'adjustment-cross-company',
        input({
          warehouse_id: ids.otherWarehouse,
          lines: [
            {
              sku_id: ids.otherSku,
              stock_location_id: ids.otherLocation,
              sku_unit_id: ids.otherSkuUnit,
              quantity_delta: '1',
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
  });

  it('submits, approves and atomically posts positive and negative lines once', async () => {
    const draft = await service.create(
      actor,
      'adjustment-post-create',
      input({
        lines: [
          input().lines[0]!,
          {
            sku_id: ids.skuTwo,
            stock_location_id: ids.location,
            sku_unit_id: ids.skuUnitTwo,
            quantity_delta: '-3',
          },
        ],
      }),
    );
    const submitted = await service.submitForApproval(
      actor,
      'adjustment-submit',
      draft.id,
      draft.version_no,
    );
    expect(submitted).toMatchObject({ status: 'PENDING_APPROVAL', version_no: 2 });
    const approved = await approve(submitted);
    expect(approved).toMatchObject({ status: 'APPROVED', version_no: 3 });
    const approvalEvidence = await sql<{
      approved_events: number;
      ledger: number;
    }>`SELECT
      (SELECT count(*)::int FROM outbox_events WHERE event_type='inventory.adjustment.approved'
        AND aggregate_id=${draft.id}) AS approved_events,
      (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_ADJUSTMENT'
        AND reference_id=${draft.id}) AS ledger`.execute(db);
    expect(approvalEvidence.rows[0]).toEqual({ approved_events: 1, ledger: 0 });
    const posted = await service.post(actor, 'adjustment-post', draft.id, 3);
    expect(posted).toMatchObject({ status: 'POSTED', version_no: 4 });
    expect(posted.inventory_posting_id).toBe(posted.lines[0]?.inventory_posting_id);
    expect(
      posted.lines.every((line) => line.inventory_posting_id && line.inventory_ledger_id),
    ).toBe(true);
    const evidence = await sql<{
      ledger: number;
      adjustment_audit: number;
      adjustment_outbox: number;
      sku_one: string;
      sku_two: string;
    }>`SELECT
      (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_ADJUSTMENT'
        AND reference_id=${draft.id}) AS ledger,
      (SELECT count(*)::int FROM audit_logs WHERE action='inventory.adjustment.posted'
        AND entity_id=${draft.id}) AS adjustment_audit,
      (SELECT count(*)::int FROM outbox_events WHERE event_type='inventory.adjustment.posted'
        AND aggregate_id=${draft.id}) AS adjustment_outbox,
      (SELECT qty_balance::text FROM stock_balances WHERE company_id=${ids.company}
        AND sku_id=${ids.sku} AND stock_location_id=${ids.location}) AS sku_one,
      (SELECT qty_balance::text FROM stock_balances WHERE company_id=${ids.company}
        AND sku_id=${ids.skuTwo} AND stock_location_id=${ids.location}) AS sku_two`.execute(db);
    expect(evidence.rows[0]).toEqual({
      ledger: 2,
      adjustment_audit: 1,
      adjustment_outbox: 1,
      sku_one: '2.5000',
      sku_two: '7.0000',
    });
    expect(new Set(posted.lines.map((line) => line.inventory_posting_id)).size).toBe(1);
    const replay = await service.post(actor, 'adjustment-post', draft.id, 3);
    expect(replay).toEqual(posted);
    await expect(
      service.update(actor, 'posted-edit', draft.id, 4, { notes: 'Forbidden' }),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(service.cancel(actor, 'posted-cancel', draft.id, 4)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
  });

  it('rolls back every line and leaves the document approved when one line fails', async () => {
    const draft = await service.create(
      actor,
      'adjustment-rollback-create',
      input({
        lines: [
          { ...input().lines[0]!, quantity_delta: '1' },
          {
            sku_id: ids.skuTwo,
            stock_location_id: ids.location,
            sku_unit_id: ids.skuUnitTwo,
            quantity_delta: '-100',
          },
        ],
      }),
    );
    const approved = await approve(
      await service.submitForApproval(
        actor,
        'adjustment-rollback-submit',
        draft.id,
        draft.version_no,
      ),
    );
    await expect(
      service.post(actor, 'adjustment-rollback-post', draft.id, approved.version_no),
    ).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    const state = await service.detail(actor, draft.id);
    expect(state.status).toBe('APPROVED');
    const ledger = await sql<{ count: number }>`SELECT count(*)::int AS count FROM inventory_ledger
      WHERE reference_type='STOCK_ADJUSTMENT' AND reference_id=${draft.id}`.execute(db);
    expect(ledger.rows[0]?.count).toBe(0);
  });

  it('cancels only drafts and preserves zero stock effect', async () => {
    const draft = await service.create(actor, 'adjustment-cancel-create', input());
    const cancelled = await service.cancel(actor, 'adjustment-cancel', draft.id, draft.version_no);
    expect(cancelled.status).toBe('CANCELLED');
    await expect(
      service.post(actor, 'cancelled-post', draft.id, cancelled.version_no),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  });

  it('rolls back adjustment, ledger, audit, outbox, and idempotency on injected failures', async () => {
    const cases = [
      {
        name: 'audit',
        audit: new FailingAuditService(),
        idempotency,
        outbox,
      },
      {
        name: 'outbox',
        audit,
        idempotency,
        outbox: new FailingOutboxService(),
      },
      {
        name: 'idempotency',
        audit,
        idempotency: new FailingIdempotencyService(),
        outbox,
      },
    ];
    for (const failure of cases) {
      const draft = await service.create(actor, `adjustment-${failure.name}-create`, input());
      const approved = await approve(
        await service.submitForApproval(
          actor,
          `adjustment-${failure.name}-submit`,
          draft.id,
          draft.version_no,
        ),
      );
      const failingPosting = new InventoryPostingService(
        db,
        failure.audit,
        failure.idempotency,
        failure.outbox,
      );
      const failingService = new StockAdjustmentService(
        db,
        access,
        approvals,
        failingPosting,
        failure.audit,
        failure.idempotency,
        failure.outbox,
      );
      await expect(
        failingService.post(
          actor,
          `adjustment-${failure.name}-post`,
          draft.id,
          approved.version_no,
        ),
      ).rejects.toThrow(`injected adjustment ${failure.name} failure`);
      expect(await service.detail(actor, draft.id)).toMatchObject({
        status: 'APPROVED',
        version_no: approved.version_no,
      });
      const evidence = await sql<{ ledger: number; keys: number }>`SELECT
        (SELECT count(*)::int FROM inventory_ledger WHERE reference_id=${draft.id}) AS ledger,
        (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${ids.company}
          AND key_value=${`adjustment-${failure.name}-post`}) AS keys`.execute(db);
      expect(evidence.rows[0]).toEqual({ ledger: 0, keys: 0 });
    }
  });

  it('enforces idempotent create replay and changed-body conflict', async () => {
    const first = await service.create(actor, 'adjustment-idempotent', input({ notes: 'Same' }));
    expect(await service.create(actor, 'adjustment-idempotent', input({ notes: 'Same' }))).toEqual(
      first,
    );
    await expect(
      service.create(actor, 'adjustment-idempotent', input({ notes: 'Changed' })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it.each(['REJECTED', 'RETURNED'] as const)(
    'keeps adjustment pending after approval %s and permits revision plus superseding resubmission',
    async (outcome) => {
      const draft = await service.create(actor, `adjustment-${outcome}-create`, input());
      const submitted = await service.submitForApproval(
        actor,
        `adjustment-${outcome}-submit`,
        draft.id,
        draft.version_no,
      );
      const afterOutcome = await completeApprovalWithoutSubjectMutation(submitted, outcome);
      expect(afterOutcome).toMatchObject({
        status: 'PENDING_APPROVAL',
        approval_status: outcome,
        effective_workflow_label: outcome,
        version_no: submitted.version_no,
      });
      const zeroEffect = await sql<{ ledger: number; approved_events: number }>`SELECT
        (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_ADJUSTMENT'
          AND reference_id=${draft.id}) AS ledger,
        (SELECT count(*)::int FROM outbox_events WHERE event_type='inventory.adjustment.approved'
          AND aggregate_id=${draft.id}) AS approved_events`.execute(db);
      expect(zeroEffect.rows[0]).toEqual({ ledger: 0, approved_events: 0 });

      const revised = await service.update(
        actor,
        `adjustment-${outcome}-revise`,
        draft.id,
        afterOutcome.version_no,
        { notes: `${outcome} revised` },
      );
      const resubmitted = await service.submitForApproval(
        actor,
        `adjustment-${outcome}-resubmit`,
        draft.id,
        revised.version_no,
      );
      expect(resubmitted).toMatchObject({
        status: 'PENDING_APPROVAL',
        approval_status: 'PENDING',
        effective_workflow_label: 'PENDING_APPROVAL',
        version_no: revised.version_no + 1,
      });
      expect(resubmitted.approval_request_id).not.toBe(submitted.approval_request_id);
      const predecessor = await sql<{ supersedes_approval_request_id: string | null }>`SELECT
        supersedes_approval_request_id FROM approval_requests
        WHERE company_id=${ids.company} AND id=${resubmitted.approval_request_id}`.execute(db);
      expect(predecessor.rows[0]?.supersedes_approval_request_id).toBe(
        submitted.approval_request_id,
      );
    },
  );

  it.each(['CANCELLED', 'EXPIRED'] as const)(
    'keeps adjustment pending after approval %s, rejects resubmission, and permits domain cancellation',
    async (outcome) => {
      const draft = await service.create(actor, `adjustment-${outcome}-create`, input());
      const submitted = await service.submitForApproval(
        actor,
        `adjustment-${outcome}-submit`,
        draft.id,
        draft.version_no,
      );
      const afterOutcome = await completeApprovalWithoutSubjectMutation(submitted, outcome);
      expect(afterOutcome).toMatchObject({
        status: 'PENDING_APPROVAL',
        approval_status: outcome,
        effective_workflow_label: outcome,
        version_no: submitted.version_no,
      });
      await expect(
        service.submitForApproval(
          actor,
          `adjustment-${outcome}-resubmit`,
          draft.id,
          afterOutcome.version_no,
        ),
      ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
      const cancelled = await service.cancel(
        actor,
        `adjustment-${outcome}-domain-cancel`,
        draft.id,
        afterOutcome.version_no,
      );
      expect(cancelled).toMatchObject({
        status: 'CANCELLED',
        approval_status: outcome,
        effective_workflow_label: 'CANCELLED',
        version_no: afterOutcome.version_no + 1,
      });
      const effects = await sql<{ ledger: number; postings: number }>`SELECT
        (SELECT count(*)::int FROM inventory_ledger WHERE reference_type='STOCK_ADJUSTMENT'
          AND reference_id=${draft.id}) AS ledger,
        (SELECT count(*)::int FROM inventory_postings WHERE reference_type='STOCK_ADJUSTMENT'
          AND reference_id=${draft.id}) AS postings`.execute(db);
      expect(effects.rows[0]).toEqual({ ledger: 0, postings: 0 });
    },
  );

  it('replays initial submit idempotently and rejects changed command body for the same key', async () => {
    const draft = await service.create(actor, 'adjustment-submit-replay-create', input());
    const submitted = await service.submitForApproval(
      actor,
      'adjustment-submit-replay',
      draft.id,
      draft.version_no,
    );
    expect(
      await service.submitForApproval(
        actor,
        'adjustment-submit-replay',
        draft.id,
        draft.version_no,
      ),
    ).toEqual(submitted);
    await expect(
      service.submitForApproval(actor, 'adjustment-submit-replay', draft.id, submitted.version_no),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('fails missing permission and explicit permission DENY closed', async () => {
    const unprivilegedActor: ActorContext = {
      ...actor,
      userId: ids.otherUser,
      companyId: ids.otherCompany,
      sessionId: randomUUID(),
      requestId: randomUUID(),
    };
    await expect(service.list(unprivilegedActor, { pageSize: 25 })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    const denyRole = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${denyRole},${ids.company},'ADJUSTMENT_DENY','Adjustment deny',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${ids.company},${ids.user},${denyRole},'2026-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${denyRole},id,'DENY',${ids.user} FROM permissions
      WHERE code='inventory.adjustment.create'`.execute(db);
    expect(await access.hasPermission(actor, 'inventory.adjustment.create')).toBe(false);
    await expect(service.create(actor, 'adjustment-explicit-deny', input())).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
