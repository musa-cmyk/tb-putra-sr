import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockAdjustmentService } from '../../src/modules/inventory/stock-adjustment.service.js';
import { StockOpnameService } from '../../src/modules/inventory/stock-opname.service.js';
import { StockTransferService } from '../../src/modules/inventory/stock-transfer.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const ids = {
  company: '73000000-0000-4000-8000-000000000001',
  otherCompany: '73000000-0000-4000-8000-000000000002',
  user: '73000000-0000-4000-8000-000000000003',
  otherUser: '73000000-0000-4000-8000-000000000004',
  role: '73000000-0000-4000-8000-000000000005',
  visibleBranch: '73000000-0000-4000-8000-000000000006',
  deniedBranch: '73000000-0000-4000-8000-000000000007',
  neutralBranch: '73000000-0000-4000-8000-000000000008',
  otherBranch: '73000000-0000-4000-8000-000000000009',
  visibleWarehouse: '73000000-0000-4000-8000-000000000010',
  deniedWarehouse: '73000000-0000-4000-8000-000000000011',
  neutralWarehouse: '73000000-0000-4000-8000-000000000012',
  otherWarehouseA: '73000000-0000-4000-8000-000000000013',
  otherWarehouseB: '73000000-0000-4000-8000-000000000014',
  reason: '73000000-0000-4000-8000-000000000015',
  otherReason: '73000000-0000-4000-8000-000000000016',
} as const;

interface WorkflowFixture {
  visibleIds: string[];
  deniedIds: string[];
  otherCompanyId: string;
}

describe('F2-A scoped workflow list pagination', () => {
  let db: Database;
  let close: () => Promise<void>;
  let transfers: StockTransferService;
  let adjustments: StockAdjustmentService;
  let opnames: StockOpnameService;
  let transferFixture: WorkflowFixture;
  let adjustmentFixture: WorkflowFixture;
  let opnameFixture: WorkflowFixture;

  const actor: ActorContext = {
    companyId: ids.company,
    userId: ids.user,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    const access = new AccessPolicyService(db);
    const audit = new AuditService();
    const idempotency = new IdempotencyService();
    const outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    const approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    const posting = new InventoryPostingService(db, audit, idempotency, outbox);
    transfers = new StockTransferService(
      db,
      access,
      approvals,
      posting,
      audit,
      idempotency,
      outbox,
    );
    adjustments = new StockAdjustmentService(
      db,
      access,
      approvals,
      posting,
      audit,
      idempotency,
      outbox,
    );
    opnames = new StockOpnameService(db, access, approvals, posting, audit, idempotency, outbox);

    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'PAGE','Pagination Tenant'),
      (${ids.otherCompany},'PAGE-OTHER','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'page-reader','ACTIVE',true,${ids.user}),
      (${ids.otherUser},${ids.otherCompany},'other-reader','ACTIVE',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
      (${ids.visibleBranch},${ids.company},'VISIBLE','Visible','{}',${ids.user}),
      (${ids.deniedBranch},${ids.company},'DENIED','Denied','{}',${ids.user}),
      (${ids.neutralBranch},${ids.company},'NEUTRAL','Neutral','{}',${ids.user}),
      (${ids.otherBranch},${ids.otherCompany},'OTHER','Other','{}',${ids.otherUser})`.execute(db);
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
      (${ids.visibleWarehouse},${ids.company},${ids.visibleBranch},'VISIBLE','Visible','{}',${ids.user}),
      (${ids.deniedWarehouse},${ids.company},${ids.deniedBranch},'DENIED','Denied','{}',${ids.user}),
      (${ids.neutralWarehouse},${ids.company},${ids.neutralBranch},'NEUTRAL','Neutral','{}',${ids.user}),
      (${ids.otherWarehouseA},${ids.otherCompany},${ids.otherBranch},'OTHER-A','Other A','{}',${ids.otherUser}),
      (${ids.otherWarehouseB},${ids.otherCompany},${ids.otherBranch},'OTHER-B','Other B','{}',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
      (${ids.reason},${ids.company},'INVENTORY','PAGE','Pagination',${ids.user}),
      (${ids.otherReason},${ids.otherCompany},'INVENTORY','PAGE','Pagination',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES(${ids.role},${ids.company},'WORKFLOW_READER','Workflow Reader',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES(${ids.company},${ids.user},${ids.role},'2020-01-01Z',${ids.user})`.execute(db);
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${ids.company},${ids.role},id,'ALLOW',${ids.user} FROM permissions
      WHERE code IN ('transfer.read','inventory.adjustment.read','inventory.opname.read')`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,role_id,scope_type,scope_id,effect,created_by) VALUES
      (${ids.company},${ids.role},'WAREHOUSE',${ids.visibleWarehouse},'ALLOW',${ids.user}),
      (${ids.company},${ids.role},'WAREHOUSE',${ids.deniedWarehouse},'ALLOW',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES(${ids.company},${ids.user},'WAREHOUSE',${ids.deniedWarehouse},'DENY',${ids.user})`.execute(
      db,
    );

    transferFixture = await seedTransferRows();
    adjustmentFixture = await seedAdjustmentRows();
    opnameFixture = await seedOpnameRows();
  }, 60_000);

  afterAll(async () => close());

  function timestamp(index: number): Date {
    return new Date(Date.UTC(2026, 8, 28, 23, 59 - index));
  }

  async function seedTransferRows(): Promise<WorkflowFixture> {
    const deniedIds: string[] = [];
    const visibleIds: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const id = randomUUID();
      deniedIds.push(id);
      await insertTransfer(
        id,
        `TRF-HEAD-H-${index}`,
        ids.deniedWarehouse,
        ids.neutralWarehouse,
        index,
      );
    }
    for (let index = 0; index < 7; index += 1) {
      const visible = ![1, 3].includes(index);
      const id = randomUUID();
      if (visible) visibleIds.push(id);
      else deniedIds.push(id);
      await insertTransfer(
        id,
        `TRF-${visible ? 'V' : 'H'}-${index}`,
        visible ? ids.visibleWarehouse : ids.deniedWarehouse,
        ids.neutralWarehouse,
        9 + index,
      );
    }
    const otherCompanyId = randomUUID();
    await sql`INSERT INTO stock_transfers(
      id,company_id,source_branch_id,source_warehouse_id,destination_branch_id,
      destination_warehouse_id,document_no,reason_code_id,correlation_id,created_at,created_by
    ) VALUES (
      ${otherCompanyId},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouseA},
      ${ids.otherBranch},${ids.otherWarehouseB},'TRF-OTHER',${ids.otherReason},'other-transfer',
      ${timestamp(-1)},${ids.otherUser}
    )`.execute(db);
    return { visibleIds, deniedIds, otherCompanyId };
  }

  async function insertTransfer(
    id: string,
    documentNo: string,
    sourceWarehouse: string,
    destinationWarehouse: string,
    order: number,
  ): Promise<void> {
    const sourceBranch =
      sourceWarehouse === ids.visibleWarehouse ? ids.visibleBranch : ids.deniedBranch;
    const destinationBranch =
      destinationWarehouse === ids.neutralWarehouse ? ids.neutralBranch : ids.deniedBranch;
    await sql`INSERT INTO stock_transfers(
      id,company_id,source_branch_id,source_warehouse_id,destination_branch_id,
      destination_warehouse_id,document_no,reason_code_id,correlation_id,created_at,created_by
    ) VALUES (
      ${id},${ids.company},${sourceBranch},${sourceWarehouse},${destinationBranch},
      ${destinationWarehouse},${documentNo},${ids.reason},${`transfer-${documentNo}`},
      ${timestamp(order)},${ids.user}
    )`.execute(db);
  }

  async function seedAdjustmentRows(): Promise<WorkflowFixture> {
    const deniedIds: string[] = [];
    const visibleIds: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const id = randomUUID();
      deniedIds.push(id);
      await insertAdjustment(id, `ADJ-HEAD-H-${index}`, false, index);
    }
    for (let index = 0; index < 7; index += 1) {
      const visible = ![1, 3].includes(index);
      const id = randomUUID();
      if (visible) visibleIds.push(id);
      else deniedIds.push(id);
      await insertAdjustment(id, `ADJ-${visible ? 'V' : 'H'}-${index}`, visible, 9 + index);
    }
    const otherCompanyId = randomUUID();
    await sql`INSERT INTO stock_adjustments(
      id,company_id,branch_id,warehouse_id,document_no,adjustment_type,reason_code_id,
      correlation_id,created_at,created_by
    ) VALUES (
      ${otherCompanyId},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouseA},
      'ADJ-OTHER','MANUAL',${ids.otherReason},'other-adjustment',${timestamp(-1)},${ids.otherUser}
    )`.execute(db);
    return { visibleIds, deniedIds, otherCompanyId };
  }

  async function insertAdjustment(
    id: string,
    documentNo: string,
    visible: boolean,
    order: number,
  ): Promise<void> {
    await sql`INSERT INTO stock_adjustments(
      id,company_id,branch_id,warehouse_id,document_no,adjustment_type,reason_code_id,
      correlation_id,created_at,created_by
    ) VALUES (
      ${id},${ids.company},${visible ? ids.visibleBranch : ids.deniedBranch},
      ${visible ? ids.visibleWarehouse : ids.deniedWarehouse},${documentNo},'MANUAL',${ids.reason},
      ${`adjustment-${documentNo}`},${timestamp(order)},${ids.user}
    )`.execute(db);
  }

  async function seedOpnameRows(): Promise<WorkflowFixture> {
    const deniedIds: string[] = [];
    const visibleIds: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const id = randomUUID();
      deniedIds.push(id);
      await insertOpname(id, `OPN-HEAD-H-${index}`, false, index);
    }
    for (let index = 0; index < 7; index += 1) {
      const visible = ![1, 3].includes(index);
      const id = randomUUID();
      if (visible) visibleIds.push(id);
      else deniedIds.push(id);
      await insertOpname(id, `OPN-${visible ? 'V' : 'H'}-${index}`, visible, 9 + index);
    }
    const otherCompanyId = randomUUID();
    await sql`INSERT INTO stock_opnames(
      id,company_id,branch_id,warehouse_id,document_no,reason_code_id,snapshot_at,started_at,
      correlation_id,created_by
    ) VALUES (
      ${otherCompanyId},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouseA},
      'OPN-OTHER',${ids.otherReason},${timestamp(-1)},${timestamp(-1)},'other-opname',${ids.otherUser}
    )`.execute(db);
    return { visibleIds, deniedIds, otherCompanyId };
  }

  async function insertOpname(
    id: string,
    documentNo: string,
    visible: boolean,
    order: number,
  ): Promise<void> {
    await sql`INSERT INTO stock_opnames(
      id,company_id,branch_id,warehouse_id,document_no,reason_code_id,snapshot_at,started_at,
      correlation_id,created_by
    ) VALUES (
      ${id},${ids.company},${visible ? ids.visibleBranch : ids.deniedBranch},
      ${visible ? ids.visibleWarehouse : ids.deniedWarehouse},${documentNo},${ids.reason},
      ${timestamp(order)},${timestamp(order)},${`opname-${documentNo}`},${ids.user}
    )`.execute(db);
  }

  async function assertCompletePagination(
    fixture: WorkflowFixture,
    load: (cursor?: string) => Promise<{ items: Array<{ id: string }>; next: string | null }>,
  ): Promise<void> {
    const first = await load();
    expect(first.items.map((item) => item.id)).toEqual(fixture.visibleIds.slice(0, 2));
    expect(first.next).not.toBeNull();

    const second = await load(first.next!);
    expect(second.items.map((item) => item.id)).toEqual(fixture.visibleIds.slice(2, 4));
    expect(second.next).not.toBeNull();

    const final = await load(second.next!);
    expect(final.items.map((item) => item.id)).toEqual(fixture.visibleIds.slice(4));
    expect(final.next).toBeNull();

    const returned = [...first.items, ...second.items, ...final.items].map((item) => item.id);
    expect(returned).toEqual(fixture.visibleIds);
    expect(new Set(returned).size).toBe(returned.length);
    expect(returned).not.toContain(fixture.otherCompanyId);
    for (const denied of fixture.deniedIds) expect(returned).not.toContain(denied);
  }

  it('paginates stock transfers after source/destination warehouse authorization', async () => {
    await assertCompletePagination(transferFixture, async (cursor) =>
      transfers.list(actor, { pageSize: 2, ...(cursor ? { cursor } : {}) }),
    );
  });

  it('paginates stock adjustments after DENY-wins warehouse authorization', async () => {
    await assertCompletePagination(adjustmentFixture, async (cursor) =>
      adjustments.list(actor, { pageSize: 2, ...(cursor ? { cursor } : {}) }),
    );
  });

  it('paginates stock opname after DENY-wins warehouse authorization', async () => {
    await assertCompletePagination(opnameFixture, async (cursor) =>
      opnames.list(actor, { pageSize: 2, ...(cursor ? { cursor } : {}) }),
    );
  });
});
