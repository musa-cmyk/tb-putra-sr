import { randomUUID } from 'node:crypto';
import type { Database, JsonValue } from '@tbpsr/database';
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
import { StockTransferApprovalAdapter } from '../../src/modules/inventory/stock-transfer-approval.adapter.js';
import { StockTransferDiscrepancyApprovalAdapter } from '../../src/modules/inventory/stock-transfer-discrepancy-approval.adapter.js';
import {
  isPositiveTransferQuantity,
  subtractTransferQuantities,
  sumTransferQuantities,
  transferQuantitiesEqual,
} from '../../src/modules/inventory/stock-transfer-quantity.js';
import {
  StockTransferService,
  type TransferView,
} from '../../src/modules/inventory/stock-transfer.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const ids = {
  company: '68000000-0000-4000-8000-000000000001',
  user: '68000000-0000-4000-8000-000000000002',
  sourceBranch: '68000000-0000-4000-8000-000000000003',
  destinationBranch: '68000000-0000-4000-8000-000000000004',
  sourceWarehouse: '68000000-0000-4000-8000-000000000005',
  destinationWarehouse: '68000000-0000-4000-8000-000000000006',
  sourceLocation: '68000000-0000-4000-8000-000000000007',
  destinationLocation: '68000000-0000-4000-8000-000000000008',
  transitLocation: '68000000-0000-4000-8000-000000000009',
  quarantineLocation: '68000000-0000-4000-8000-000000000010',
  category: '68000000-0000-4000-8000-000000000011',
  unit: '68000000-0000-4000-8000-000000000012',
  product: '68000000-0000-4000-8000-000000000013',
  sku: '68000000-0000-4000-8000-000000000014',
  skuUnit: '68000000-0000-4000-8000-000000000015',
  reason: '68000000-0000-4000-8000-000000000016',
  makerRole: '68000000-0000-4000-8000-000000000017',
  approverRole: '68000000-0000-4000-8000-000000000018',
  transferPolicy: '68000000-0000-4000-8000-000000000019',
  discrepancyPolicy: '68000000-0000-4000-8000-000000000020',
} as const;

describe('F2-A.5 warehouse transfer workflow', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: StockTransferService;
  let transferAdapter: StockTransferApprovalAdapter;
  let discrepancyAdapter: StockTransferDiscrepancyApprovalAdapter;
  let posting: InventoryPostingService;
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
    const access = new AccessPolicyService(db),
      audit = new AuditService(),
      idempotency = new IdempotencyService();
    outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    const approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    posting = new InventoryPostingService(db, audit, idempotency, outbox);
    transferAdapter = new StockTransferApprovalAdapter(registry, access);
    discrepancyAdapter = new StockTransferDiscrepancyApprovalAdapter(registry, access, posting);
    transferAdapter.onModuleInit();
    discrepancyAdapter.onModuleInit();
    service = new StockTransferService(db, access, approvals, posting, audit, idempotency, outbox);
    await sql`INSERT INTO companies(id,code,name) VALUES(${ids.company},'TRF','Transfer Tenant')`.execute(
      db,
    );
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES(${ids.user},${ids.company},'transfer-user','ACTIVE',true,${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,status,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,security_epoch,csrf_token_hash,created_by) VALUES(${actor.sessionId},${ids.company},${ids.user},'OPERATIONS_WEB','ACTIVE',now(),now(),now()+interval '1 hour',now()+interval '1 day',1,${'a'.repeat(64)},${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${ids.sourceBranch},${ids.company},'SRC','Source','{}',${ids.user}),(${ids.destinationBranch},${ids.company},'DST','Destination','{}',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES(${ids.sourceWarehouse},${ids.company},${ids.sourceBranch},'SRC','Source','{}',${ids.user}),(${ids.destinationWarehouse},${ids.company},${ids.destinationBranch},'DST','Destination','{}',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES(${ids.sourceLocation},${ids.company},${ids.sourceBranch},${ids.sourceWarehouse},'WAREHOUSE','SRC','Source',true,${ids.user}),(${ids.destinationLocation},${ids.company},${ids.destinationBranch},${ids.destinationWarehouse},'WAREHOUSE','DST','Destination',true,${ids.user}),(${ids.transitLocation},${ids.company},NULL,NULL,'IN_TRANSIT','IN-TRANSIT','In Transit',false,${ids.user}),(${ids.quarantineLocation},${ids.company},NULL,NULL,'QUARANTINE','QUARANTINE','Quarantine',false,${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES(${ids.category},${ids.company},'CAT','Category',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES(${ids.unit},${ids.company},'PCS','Piece','COUNT',4,${ids.user})`.execute(
      db,
    );
    await db.transaction().execute(async (trx) => {
      await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES(${ids.product},${ids.company},'P1','Product',${ids.category},${ids.user})`.execute(
        trx,
      );
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES(${ids.sku},${ids.company},${ids.product},'SKU-1',${ids.unit},${ids.user})`.execute(
        trx,
      );
      await sql`INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by) VALUES(${ids.skuUnit},${ids.company},${ids.sku},${ids.unit},1,'2026-01-01Z',${ids.user})`.execute(
        trx,
      );
    });
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES(${ids.reason},${ids.company},'INVENTORY','TRANSFER','Transfer',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${ids.makerRole},${ids.company},'TRANSFER_USER','Transfer User',${ids.user}),(${ids.approverRole},${ids.company},'TRANSFER_APPROVER','Transfer Approver',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${ids.company},${ids.user},${ids.makerRole},'2026-01-01Z',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${ids.company},${ids.makerRole},id,'ALLOW',${ids.user} FROM permissions WHERE code LIKE 'transfer.%' OR code='approval.action.create'`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${ids.company},${ids.user},'WAREHOUSE',${ids.sourceWarehouse},'ALLOW',${ids.user}),(${ids.company},${ids.user},'WAREHOUSE',${ids.destinationWarehouse},'ALLOW',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${ids.transferPolicy},${ids.company},'inventory','inventory.transfer.approve','WAREHOUSE',${ids.sourceWarehouse},'{}','2026-01-01Z',${ids.user}),(${ids.discrepancyPolicy},${ids.company},'inventory','inventory.transfer.discrepancy.resolve','WAREHOUSE',${ids.sourceWarehouse},'{}','2026-01-01Z',${ids.user})`.execute(
      db,
    );
    for (const policy of [ids.transferPolicy, ids.discrepancyPolicy])
      await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${ids.company},${policy},1,${ids.approverRole},1,false,${ids.user})`.execute(
        db,
      );
    await posting.post(actor, 'transfer-stock-seed', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.sourceLocation,
      sku_id: ids.sku,
      sku_unit_id: ids.skuUnit,
      quantity: '10.0000',
      occurred_at: '2026-09-22T00:00:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
  }, 60000);
  afterAll(async () => close());

  function jsonString(value: JsonValue | undefined): string {
    if (typeof value !== 'string') throw new Error('expected JSON string');
    return value;
  }

  async function approveTransfer(view: TransferView) {
    await db.transaction().execute(async (trx) => {
      const request = await sql<{
        proposed_payload_json: JsonValue;
      }>`SELECT proposed_payload_json FROM approval_requests WHERE company_id=${ids.company} AND id=${jsonString(view.approval_request_id)}`.execute(
        trx,
      );
      const subject = (await transferAdapter.readSubject(trx, {
        actor,
        subjectId: view.id,
        actionCode: 'inventory.transfer.approve',
      }))!;
      const context = {
        transaction: trx,
        actor,
        actionCode: 'inventory.transfer.approve',
        subjectId: view.id,
        subject,
      };
      await transferAdapter.acquireSubjectLock(context);
      await transferAdapter.activateApprovedProposal(
        context,
        request.rows[0]!.proposed_payload_json,
        1,
      );
      await sql`UPDATE approval_requests SET status='APPROVED',decision_at=now(),current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user} WHERE company_id=${ids.company} AND id=${jsonString(view.approval_request_id)}`.execute(
        trx,
      );
    });
    return service.detail(actor, view.id);
  }
  async function approveDiscrepancy(id: string, requestId: string) {
    await db.transaction().execute(async (trx) => {
      const request = await sql<{
        proposed_payload_json: JsonValue;
      }>`SELECT proposed_payload_json FROM approval_requests WHERE company_id=${ids.company} AND id=${requestId}`.execute(
        trx,
      );
      const subject = (await discrepancyAdapter.readSubject(trx, {
        actor,
        subjectId: id,
        actionCode: 'inventory.transfer.discrepancy.resolve',
      }))!;
      const context = {
        transaction: trx,
        actor,
        actionCode: 'inventory.transfer.discrepancy.resolve',
        subjectId: id,
        subject,
      };
      await discrepancyAdapter.acquireSubjectLock(context);
      await discrepancyAdapter.activateApprovedProposal(
        context,
        request.rows[0]!.proposed_payload_json,
        1,
      );
      await sql`UPDATE approval_requests SET status='APPROVED',decision_at=now(),current_approver_role_id=NULL,version_no=version_no+1,updated_at=now(),updated_by=${ids.user} WHERE company_id=${ids.company} AND id=${requestId}`.execute(
        trx,
      );
    });
  }

  it('uses exact four-decimal transfer arithmetic without binary floating-point drift', () => {
    expect(isPositiveTransferQuantity('0.0001')).toBe(true);
    expect(isPositiveTransferQuantity('0.0000')).toBe(false);
    expect(subtractTransferQuantities('1.2300', '0.2300')).toBe('1.0000');
    expect(subtractTransferQuantities('999999999999999.9999', '999999999999999.9998')).toBe(
      '0.0001',
    );
    expect(sumTransferQuantities(['999999999999999.9998', '0.0001'])).toBe('999999999999999.9999');
    expect(transferQuantitiesEqual('999999999999999.9999', '999999999999999.9999')).toBe(true);
  });

  it('preserves one transfer identity through request, reservation, partial dispatch, receipt, discrepancy resolution, and completion', async () => {
    const draft = await service.create(actor, 'trf-create', {
      source_warehouse_id: ids.sourceWarehouse,
      destination_warehouse_id: ids.destinationWarehouse,
      reason_code_id: ids.reason,
      lines: [
        {
          sku_id: ids.sku,
          sku_unit_id: ids.skuUnit,
          source_stock_location_id: ids.sourceLocation,
          destination_stock_location_id: ids.destinationLocation,
          quantity: '10.0000',
        },
      ],
    });
    expect(draft).toMatchObject({ status: 'DRAFT', version_no: 1 });
    expect(
      await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM inventory_ledger WHERE reference_id=${draft.id}`
        .execute(db)
        .then((r) => r.rows[0]!.n),
    ).toBe(0);
    const requested = await service.request(actor, 'trf-request', draft.id, draft.version_no);
    expect(requested).toMatchObject({ status: 'REQUESTED', approval_status: 'PENDING' });
    expect(
      await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM stock_reservations WHERE stock_transfer_id=${draft.id}`
        .execute(db)
        .then((r) => r.rows[0]!.n),
    ).toBe(0);
    const approved = await approveTransfer(requested);
    expect(approved.status).toBe('APPROVED');
    expect(
      await sql<{
        reserved: string;
      }>`SELECT reserved_qty::text AS reserved FROM stock_balances WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND stock_location_id=${ids.sourceLocation}`
        .execute(db)
        .then((r) => r.rows[0]!.reserved),
    ).toBe('10.0000');
    const line = (approved.lines as Array<Record<string, JsonValue>>)[0]!;
    const partial = await service.dispatch(actor, 'trf-dispatch-1', draft.id, approved.version_no, {
      dispatch_id: randomUUID(),
      lines: [{ line_id: jsonString(line.id), quantity_base: '4.0000' }],
    });
    expect(partial.status).toBe('SHIPPED');
    expect(
      await sql<{ reserved: string }>`SELECT reserved_qty::text AS reserved FROM stock_balances
        WHERE company_id=${ids.company} AND sku_id=${ids.sku}
          AND stock_location_id=${ids.sourceLocation}`
        .execute(db)
        .then((r) => r.rows[0]!.reserved),
    ).toBe('6.0000');
    await expect(
      service.cancel(actor, 'trf-cancel-after-dispatch', draft.id, partial.version_no),
    ).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    const finalDispatch = await service.dispatch(
      actor,
      'trf-dispatch-2',
      draft.id,
      partial.version_no,
      {
        dispatch_id: randomUUID(),
        lines: [{ line_id: jsonString(line.id), quantity_base: '6.0000' }],
      },
    );
    expect(finalDispatch.status).toBe('IN_TRANSIT');
    const receiptInput = {
      receipt_id: randomUUID(),
      lines: [
        {
          line_id: jsonString(line.id),
          accepted_qty_base: '7.0000',
          shortage_qty_base: '3.0000',
          reason_code_id: ids.reason,
        },
      ],
    };
    const receipt = await service.receive(
      actor,
      'trf-receive',
      draft.id,
      finalDispatch.version_no,
      receiptInput,
    );
    expect(receipt.status).toBe('RECEIVED');
    expect(
      await service.receive(actor, 'trf-receive', draft.id, finalDispatch.version_no, receiptInput),
    ).toEqual(receipt);
    const discrepancies = await service.discrepancies(actor, draft.id);
    expect(discrepancies).toHaveLength(1);
    expect(discrepancies[0]).toMatchObject({ category: 'SHORT_RECEIPT', status: 'OPEN' });
    const proposed = await service.requestDiscrepancyResolution(
      actor,
      'trf-disc-request',
      draft.id,
      discrepancies[0]!.id,
      discrepancies[0]!.version_no,
      { resolution_code: 'CONFIRM_SHORTAGE' },
    );
    await approveDiscrepancy(proposed.id, jsonString(proposed.approval_request_id));
    const beforeComplete = await service.detail(actor, draft.id);
    const completed = await service.complete(
      actor,
      'trf-complete',
      draft.id,
      beforeComplete.version_no,
    );
    expect(completed.status).toBe('COMPLETED');
    expect(
      await service.complete(actor, 'trf-complete', draft.id, beforeComplete.version_no),
    ).toEqual(completed);
    const conservation = await sql<{
      qty: string;
    }>`SELECT COALESCE(sum(qty_delta_base),0)::text AS qty FROM inventory_ledger WHERE company_id=${ids.company} AND reference_type IN('TRANSFER_DISPATCH','TRANSFER_RECEIPT')`.execute(
      db,
    );
    expect(conservation.rows[0]!.qty).toBe('0.0000');
    expect(
      await sql<{
        qty: string;
      }>`SELECT qty_balance::text AS qty FROM stock_balances WHERE company_id=${ids.company} AND sku_id=${ids.sku} AND stock_location_id=${ids.transitLocation}`
        .execute(db)
        .then((r) => r.rows[0]!.qty),
    ).toBe('0.0000');
  });

  it('rejects a same-warehouse draft and replays an identical create idempotently', async () => {
    await expect(
      service.create(actor, 'trf-invalid', {
        source_warehouse_id: ids.sourceWarehouse,
        destination_warehouse_id: ids.sourceWarehouse,
        reason_code_id: ids.reason,
        lines: [
          {
            sku_id: ids.sku,
            sku_unit_id: ids.skuUnit,
            source_stock_location_id: ids.sourceLocation,
            destination_stock_location_id: ids.sourceLocation,
            quantity: '1.0000',
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const input = {
      source_warehouse_id: ids.sourceWarehouse,
      destination_warehouse_id: ids.destinationWarehouse,
      reason_code_id: ids.reason,
      lines: [
        {
          sku_id: ids.sku,
          sku_unit_id: ids.skuUnit,
          source_stock_location_id: ids.sourceLocation,
          destination_stock_location_id: ids.destinationLocation,
          quantity: '1.0000',
        },
      ],
    };
    const first = await service.create(actor, 'trf-idempotent', input);
    expect(await service.create(actor, 'trf-idempotent', input)).toEqual(first);
  });

  it('detects exact partial and final dispatch and receipt for unsafe Number magnitudes', async () => {
    const requested = '999999999999989.9999';
    const partialQuantity = '999999999999989.9998';
    await posting.post(actor, 'transfer-large-stock-seed', {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.sourceLocation,
      sku_id: ids.sku,
      sku_unit_id: ids.skuUnit,
      quantity: requested,
      occurred_at: '2026-09-23T00:00:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });

    const draft = await service.create(actor, 'trf-large-create', {
      source_warehouse_id: ids.sourceWarehouse,
      destination_warehouse_id: ids.destinationWarehouse,
      reason_code_id: ids.reason,
      lines: [
        {
          sku_id: ids.sku,
          sku_unit_id: ids.skuUnit,
          source_stock_location_id: ids.sourceLocation,
          destination_stock_location_id: ids.destinationLocation,
          quantity: requested,
        },
      ],
    });
    const approved = await approveTransfer(
      await service.request(actor, 'trf-large-request', draft.id, draft.version_no),
    );
    const line = (approved.lines as Array<Record<string, JsonValue>>)[0]!;
    const lineId = jsonString(line.id);
    const firstDispatchId = randomUUID();
    const partialDispatch = await service.dispatch(
      actor,
      'trf-large-dispatch-partial',
      draft.id,
      approved.version_no,
      {
        dispatch_id: firstDispatchId,
        lines: [{ line_id: lineId, quantity_base: partialQuantity }],
      },
    );
    expect(partialDispatch.status).toBe('SHIPPED');
    expect((partialDispatch.lines as Array<Record<string, JsonValue>>)[0]).toMatchObject({
      remaining_to_ship_qty_base: '0.0001',
    });
    expect(
      await sql<{
        is_final: boolean;
      }>`SELECT is_final FROM transfer_dispatches WHERE id=${firstDispatchId}`
        .execute(db)
        .then((result) => result.rows[0]!.is_final),
    ).toBe(false);

    const finalDispatchId = randomUUID();
    const finalDispatch = await service.dispatch(
      actor,
      'trf-large-dispatch-final',
      draft.id,
      partialDispatch.version_no,
      {
        dispatch_id: finalDispatchId,
        lines: [{ line_id: lineId, quantity_base: '0.0001' }],
      },
    );
    expect(finalDispatch.status).toBe('IN_TRANSIT');
    expect((finalDispatch.lines as Array<Record<string, JsonValue>>)[0]).toMatchObject({
      remaining_to_ship_qty_base: '0.0000',
      remaining_in_transit_qty_base: requested,
    });
    expect(
      await sql<{
        is_final: boolean;
      }>`SELECT is_final FROM transfer_dispatches WHERE id=${finalDispatchId}`
        .execute(db)
        .then((result) => result.rows[0]!.is_final),
    ).toBe(true);

    const firstReceiptId = randomUUID();
    const partialReceipt = await service.receive(
      actor,
      'trf-large-receipt-partial',
      draft.id,
      finalDispatch.version_no,
      {
        receipt_id: firstReceiptId,
        lines: [{ line_id: lineId, accepted_qty_base: partialQuantity }],
      },
    );
    expect(partialReceipt.status).toBe('PARTIAL_RECEIVED');
    expect((partialReceipt.lines as Array<Record<string, JsonValue>>)[0]).toMatchObject({
      remaining_in_transit_qty_base: '0.0001',
    });
    expect(
      await sql<{
        is_final: boolean;
      }>`SELECT is_final FROM transfer_receipts WHERE id=${firstReceiptId}`
        .execute(db)
        .then((result) => result.rows[0]!.is_final),
    ).toBe(false);

    const finalReceiptId = randomUUID();
    const finalReceipt = await service.receive(
      actor,
      'trf-large-receipt-final',
      draft.id,
      partialReceipt.version_no,
      {
        receipt_id: finalReceiptId,
        lines: [{ line_id: lineId, accepted_qty_base: '0.0001' }],
      },
    );
    expect(finalReceipt.status).toBe('RECEIVED');
    expect((finalReceipt.lines as Array<Record<string, JsonValue>>)[0]).toMatchObject({
      remaining_in_transit_qty_base: '0.0000',
    });
    expect(
      await sql<{
        is_final: boolean;
      }>`SELECT is_final FROM transfer_receipts WHERE id=${finalReceiptId}`
        .execute(db)
        .then((result) => result.rows[0]!.is_final),
    ).toBe(true);
  });
});
