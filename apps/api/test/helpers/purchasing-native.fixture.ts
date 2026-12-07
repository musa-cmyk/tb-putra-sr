import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import {
  PurchasingKernel,
  type PurchasingRecord,
} from '../../src/modules/purchasing/purchasing-kernel.service.js';
import { PurchaseOrderService } from '../../src/modules/purchasing/purchase-order.service.js';
import { PurchaseOrderApprovalAdapter } from '../../src/modules/purchasing/purchase-order-approval.adapter.js';
import { GoodsReceiptService } from '../../src/modules/purchasing/goods-receipt.service.js';
import { GoodsReceiptApprovalAdapter } from '../../src/modules/purchasing/goods-receipt-approval.adapter.js';
import { SupplierInvoiceApprovalAdapter } from '../../src/modules/purchasing/supplier-invoice-approval.adapter.js';
import {
  PurchaseReturnPhysicalPort,
  SupplierInvoiceService,
} from '../../src/modules/purchasing/supplier-invoice.service.js';
import type {
  ReceiptInput,
  ReversalInput,
} from '../../src/modules/purchasing/purchasing.schemas.js';
import { add } from '../../src/modules/purchasing/purchasing-quantity.js';

export interface PurchasingFixturePool {
  query(query: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  connect(): Promise<{
    query(query: string, values?: unknown[]): Promise<unknown>;
    release(): void;
  }>;
}
export async function purchasingFixture(pool: PurchasingFixturePool, db: Database) {
  const company = randomUUID(),
    makerId = randomUUID(),
    checkerId = randomUUID(),
    branch = randomUUID(),
    warehouse = randomUUID(),
    location = randomUUID(),
    reason = randomUUID(),
    supplier = randomUUID(),
    makerRole = randomUUID(),
    checkerRole = randomUUID(),
    category = randomUUID(),
    unit = randomUUID();
  const maker: ActorContext = {
    companyId: company,
    userId: makerId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };
  const checker: ActorContext = {
    ...maker,
    userId: checkerId,
    sessionId: randomUUID(),
    requestId: randomUUID(),
  };
  const q = (query: string, values: unknown[] = []) => pool.query(query, values);
  await q("INSERT INTO companies(id,code,name) VALUES($1,$2,'F4 isolated test')", [
    company,
    `F4-${company.slice(0, 8)}`,
  ]);
  for (const actor of [maker, checker]) {
    await q(
      "INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES($1,$2,$3,'ACTIVE',true,$1)",
      [actor.userId, company, `f4-${actor.userId.slice(0, 8)}`],
    );
    await q(
      "INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,created_by) VALUES($1,$2,$3,'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',$4,$3)",
      [actor.sessionId, company, actor.userId, '0'.repeat(64)],
    );
    await q(
      "INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES($1,$2,'COMPANY',$1,'ALLOW',$2)",
      [company, actor.userId],
    );
  }
  await q(
    "INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES($1,$2,'F4','F4','{}',$3)",
    [branch, company, makerId],
  );
  await q(
    "INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES($1,$2,$3,'F4','F4','{}',$4)",
    [warehouse, company, branch, makerId],
  );
  await q(
    "INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by) VALUES($1,$2,$3,$4,'WAREHOUSE','F4','F4',true,$5)",
    [location, company, branch, warehouse, makerId],
  );
  await q(
    "INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES($1,$2,'PURCHASING','F4','F4 correction',$3)",
    [reason, company, makerId],
  );
  await q(
    "INSERT INTO suppliers(id,company_id,supplier_no,name,address_json,default_payment_term_days,created_by) VALUES($1,$2,'F4','F4 Supplier','{}',0,$3)",
    [supplier, company, makerId],
  );
  await q("INSERT INTO categories(id,company_id,code,name,created_by) VALUES($1,$2,'F4','F4',$3)", [
    category,
    company,
    makerId,
  ]);
  await q(
    "INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES($1,$2,'F4','F4','COUNT',4,$3)",
    [unit, company, makerId],
  );
  for (const [id, code] of [
    [makerRole, 'F4_MAKER'],
    [checkerRole, 'F4_CHECKER'],
  ])
    await q(
      'INSERT INTO roles(id,company_id,code,name,system_role,created_by) VALUES($1,$2,$3,$3,false,$4)',
      [id, company, code, makerId],
    );
  await q(
    "INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES($1,$2,$3,now()-interval '1 day',$2),($1,$4,$5,now()-interval '1 day',$2)",
    [company, makerId, makerRole, checkerId, checkerRole],
  );
  await q(
    "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code LIKE 'purchase.%' OR code LIKE 'payable.invoice.%' OR code LIKE 'master.supplier%'",
    [company, makerRole, makerId],
  );
  await q(
    "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code IN ('approval.request.read','approval.action.create')",
    [company, checkerRole, makerId],
  );
  for (const action of [
    'purchase.order.approve',
    'purchase.receipt.reverse',
    'purchase.receipt.non_po',
    'purchase.receipt.over_receive',
    // AP-01: a mismatched supplier invoice is posted after the Pemeriksa approves it.
    'payable.invoice.post',
    // AP-03 (Owner 2026-12-05): every purchase return is approved by the Pemeriksa.
    'purchase.return.create',
  ]) {
    const id = randomUUID();
    await q(
      "INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES($1,$2,'purchasing',$3,'COMPANY',$2,'{}',now()-interval '1 day',$4)",
      [id, company, action, makerId],
    );
    await q(
      'INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES($1,$2,$3,1,$4,1,false,$5)',
      [randomUUID(), company, id, checkerRole, makerId],
    );
  }
  for (const type of ['PURCHASE_ORDER', 'GOODS_RECEIPT', 'GOODS_RECEIPT_REVERSAL'])
    await q(
      "INSERT INTO document_sequences(id,company_id,document_type,prefix_template,period_pattern,reset_policy,effective_from,created_by) VALUES($1,$2,$3,$4,'NONE','NONE',now()-interval '1 day',$5)",
      [randomUUID(), company, type, `TEST-${type}-{SEQ}`, makerId],
    );
  const access = new AccessPolicyService(db),
    audit = new AuditService(),
    idempotency = new IdempotencyService(),
    outbox = new OutboxService(),
    registry = new ApprovalSubjectAdapterRegistry();
  const requests = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox),
    actions = new ApprovalActionService(db, registry, access, idempotency, audit, outbox),
    inventory = new InventoryPostingService(db, audit, idempotency, outbox),
    kernel = new PurchasingKernel(db, access, idempotency, audit, outbox),
    numbers = new DocumentNumberService(audit),
    orders = new PurchaseOrderService(kernel, numbers, requests, actions),
    receipts = new GoodsReceiptService(kernel, orders, numbers, requests, inventory);
  new PurchaseOrderApprovalAdapter(registry, orders).onModuleInit();
  new GoodsReceiptApprovalAdapter(registry, receipts).onModuleInit();
  const invoices = new SupplierInvoiceService(kernel, receipts, requests);
  new SupplierInvoiceApprovalAdapter(registry, invoices).onModuleInit();
  async function sku() {
    const product = randomUUID(),
      id = randomUUID(),
      skuUnit = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES($1,$2,$3,'F4 Product',$4,$5)",
        [product, company, product.slice(0, 8), category, makerId],
      );
      await client.query(
        'INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES($1,$2,$3,$4,$5,$6)',
        [id, company, product, id.slice(0, 8), unit, makerId],
      );
      await client.query(
        "INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by) VALUES($1,$2,$3,$4,1,now()-interval '1 day',$5)",
        [skuUnit, company, id, unit, makerId],
      );
      await client.query(
        "INSERT INTO sku_receipt_policies(id,company_id,sku_id,batch_required,expiry_required,effective_from,created_by) VALUES($1,$2,$3,false,false,now()-interval '1 day',$4)",
        [randomUUID(), company, id, makerId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return { id, skuUnit };
  }
  async function approve(
    requestId: string,
    action: 'APPROVE' | 'REJECT' | 'RETURN' = 'APPROVE',
    key = randomUUID(),
  ) {
    return actions.record(checker, requestId, key, {
      action,
      expectedVersion: 1,
      comment: action === 'APPROVE' ? null : 'F4 deterministic decision',
    });
  }
  async function draftOrder(quantities = ['10']) {
    const skus = await Promise.all(quantities.map(() => sku()));
    const row = await orders.save(maker, randomUUID(), {
      warehouse_id: warehouse,
      supplier_id: supplier,
      order_date: '2026-10-07',
      expected_date: null,
      currency_code: 'IDR',
      payment_term_days: 0,
      notes: null,
      lines: skus.map((s, index) => ({
        sku_id: s.id,
        sku_unit_id: s.skuUnit,
        qty: quantities[index]!,
        unit_price: '10.00',
        discount_amount: '0.00',
        tax_amount: '0.00',
      })),
    });
    return orders.detail(maker, row.id as string);
  }
  async function order(quantities = ['10']) {
    const row = await draftOrder(quantities);
    const submitted = await orders.submit(maker, row.id as string, randomUUID(), 1);
    await approve((submitted.approval as PurchasingRecord).id as string);
    return orders.detail(maker, row.id as string);
  }
  function receiptInput(
    po: PurchasingRecord,
    accepted: string[],
    rejected = accepted.map(() => '0'),
  ): ReceiptInput {
    return {
      warehouse_id: warehouse,
      supplier_id: supplier,
      purchase_order_id: po.id as string,
      received_at: new Date().toISOString(),
      supplier_document_no: `TEST-${randomUUID()}`,
      reason_code_id: null,
      reference: null,
      notes: null,
      lines: (po.lines as PurchasingRecord[]).map((line, index) => ({
        purchase_order_item_id: line.id as string,
        sku_id: line.sku_id as string,
        sku_unit_id: line.sku_unit_id as string,
        received_qty: add(accepted[index]!, rejected[index]!),
        accepted_qty_base: accepted[index]!,
        rejected_qty_base: rejected[index]!,
        stock_location_id: location,
        condition: 'GOOD',
        unit_cost: '10.000000',
        batch_no: null,
        expiry_date: null,
        reason_code_id: rejected[index] !== '0' ? reason : null,
        evidence_reference: null,
      })),
    };
  }
  async function receive(po: PurchasingRecord, accepted: string[], rejected?: string[]) {
    const row = await receipts.create(maker, randomUUID(), receiptInput(po, accepted, rejected));
    await receipts.post(maker, row.id as string, randomUUID(), 1);
    return receipts.detail(maker, row.id as string);
  }
  function reversalInput(gr: PurchasingRecord, quantities: string[]): ReversalInput {
    return {
      reason_code_id: reason,
      reason: 'F4 correction',
      lines: (gr.lines as PurchasingRecord[]).map((line, index) => ({
        goods_receipt_item_id: line.id as string,
        quantity_base: quantities[index]!,
      })),
    };
  }
  async function reverse(gr: PurchasingRecord, quantities: string[], key = randomUUID()) {
    return receipts.requestReversal(
      maker,
      gr.id as string,
      key,
      gr.version_no as number,
      reversalInput(gr, quantities),
    );
  }
  async function effect(gr: PurchasingRecord) {
    const result = await q(
      'SELECT coalesce(sum(qty_delta_base),0)::text AS qty FROM inventory_ledger WHERE company_id=$1 AND sku_id=ANY($2::uuid[])',
      [company, (gr.lines as PurchasingRecord[]).map((line) => line.sku_id)],
    );
    return result.rows[0]!.qty as string;
  }
  return {
    company,
    maker,
    checker,
    branch,
    warehouse,
    location,
    reason,
    supplier,
    makerRole,
    checkerRole,
    db,
    pool,
    q,
    kernel,
    registry,
    orders,
    receipts,
    actions,
    requests,
    inventory,
    numbers,
    approve,
    draftOrder,
    order,
    receive,
    receiptInput,
    reverse,
    reversalInput,
    effect,
    physicalReturn: new PurchaseReturnPhysicalPort(receipts),
    invoices,
  };
}
export type PurchasingFixture = Awaited<ReturnType<typeof purchasingFixture>>;
