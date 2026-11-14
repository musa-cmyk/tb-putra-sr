import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesReservationFixture } from './sales-reservation.fixture.js';
import {
  SalesOrderApprovalService,
  SALES_ORDER_APPROVAL_ACTION,
} from '../../src/modules/sales/sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from '../../src/modules/sales/sales-order-approval.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';

export async function salesOrderApprovalFixture(db: Database) {
  const f = await salesReservationFixture(db);
  await db.transaction().execute((trx) => f.runtime.assert(trx));
  // Assignment dan policy berikut hanya fixture database disposable yang sudah diverifikasi.
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.checkerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN('sales.order.approve','sales.order.read') ON CONFLICT DO NOTHING`.execute(
    db,
  );
  const approvalService = new SalesOrderApprovalService(f.manual, f.requests, f.reservations);
  new SalesOrderApprovalAdapter(f.registry, approvalService).onModuleInit();
  const approvalConfirm = new SalesConfirmService(
    db,
    f.writer.pricing,
    f.runtime,
    f.audit,
    f.outbox,
    f.idempotency,
    f.adapter,
    f.reservations,
    approvalService,
  );
  const orderApprovalPolicy = randomUUID(),
    orderApprovalStep = randomUUID();
  await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${orderApprovalPolicy},${f.company},'sales',${SALES_ORDER_APPROVAL_ACTION},'COUNTER',${f.counter},'{"below_minimum":true}',now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${orderApprovalStep},${f.company},${orderApprovalPolicy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
    db,
  );
  const policy = await f.policy.create(f.actor, randomUUID(), f.policyInput());
  await f.activateReservationPolicy(policy);
  const wait = new Date(policy.effective_from).getTime() - Date.now() + 25;
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  const prepareOrder = async (delivery = false) => {
    const order = await f.writer.create(
      f.cashier,
      randomUUID(),
      f.draftInput({ fulfillment_type: delivery ? 'DELIVERY' : 'PICKUP' }),
      f.context,
    );
    const proposal = await f.manual.prepare(
      f.cashier,
      randomUUID(),
      {
        order_id: order.id,
        expected_order_version: 1,
        lines: order.items.map((l) => ({
          line_id: l.id,
          price_override: '7.00',
          line_discount_amount: '0.00',
          reason_code_id: f.manualReason,
          note: 'Pengajuan pesanan sintetis',
          attachment_ids: [],
        })),
        invoice_discount_amount: '0.00',
      },
      f.context,
    );
    return { order, proposal };
  };
  return {
    ...f,
    approvalService,
    approvalConfirm,
    orderApprovalPolicy,
    orderApprovalStep,
    prepareOrder,
  };
}
