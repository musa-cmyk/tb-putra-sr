import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesConfirmManualFixture } from './sales-confirm-manual.fixture.js';
import {
  SalesReservationPolicyService,
  SALES_RESERVATION_CONFIGURE,
  SALES_RESERVATION_POLICY_ACTIVATE,
  SALES_RESERVATION_POLICY_DEACTIVATE,
  type SalesReservationPolicyRow,
} from '../../src/modules/sales/sales-reservation-policy.service.js';
import { SalesReservationPolicyApprovalAdapter } from '../../src/modules/sales/sales-reservation-policy-approval.adapter.js';
import { authorizeSalesConfirm } from '../../src/modules/sales/sales-confirm-authority.js';
import { SalesStockReservationService } from '../../src/modules/sales/sales-stock-reservation.service.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';
import { SalesCancelService } from '../../src/modules/sales/sales-cancel.service.js';

export async function salesReservationFixture(db: Database) {
  const f = await salesConfirmManualFixture(db);
  // Semua grant/step berikut hanya dataset disposable yang diperiksa runtime fixture.
  await f.db.transaction().execute((trx) => f.runtime.assert(trx));
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${SALES_RESERVATION_CONFIGURE} ON CONFLICT DO NOTHING`.execute(
    db,
  );
  const policy = new SalesReservationPolicyService(db, f.service, f.runtime);
  const reservations = new SalesStockReservationService(policy);
  const deliveryConfirm = new SalesConfirmService(
    db,
    f.writer.pricing,
    f.runtime,
    f.audit,
    f.outbox,
    f.idempotency,
    f.adapter,
    reservations,
  );
  const cancel = new SalesCancelService(
    db,
    f.writer.access,
    f.runtime,
    f.audit,
    f.outbox,
    f.idempotency,
    reservations,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.cashierRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('sales.order.cancel','inventory.reservation.read') ON CONFLICT DO NOTHING`.execute(
    db,
  );
  const cancelReason = randomUUID();
  await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,requires_attachment,created_by) VALUES(${cancelReason},${f.company},'sales.cancel','CANCEL_FIXTURE','Pembatalan sintetis untuk pengujian',true,false,${f.actor.userId})`.execute(
    db,
  );
  new SalesReservationPolicyApprovalAdapter(f.registry, policy).onModuleInit();
  for (const action of [SALES_RESERVATION_POLICY_ACTIVATE, SALES_RESERVATION_POLICY_DEACTIVATE]) {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'sales',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      db,
    );
  }
  const input = (changes: Record<string, unknown> = {}) => ({
    scope_type: 'COMPANY',
    scope_id: f.company,
    timing: 'ON_CONFIRM',
    expiry_mode: 'MANUAL_RELEASE',
    expiry_seconds: null,
    effective_from: new Date(Date.now() + 5000).toISOString(),
    effective_to: null,
    reason: 'Konfigurasi fixture sintetis; bukan nilai usaha/demo klien',
    ...changes,
  });
  const activate = async (row: SalesReservationPolicyRow, target = true) => {
    const req = await policy.propose(
      f.actor,
      randomUUID(),
      row.id,
      row.version_no,
      target,
      'Aktivasi/deaktivasi fixture sintetis',
      f.requests,
    );
    const result = await f.actions.record(f.checker, req.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    return {
      request: req,
      result,
      row: await db.transaction().execute((trx) => policy.row(trx, f.actor, row.id)),
    };
  };
  const order = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
  const resolve = () =>
    db.transaction().execute(async (trx) => {
      const grant = await authorizeSalesConfirm(
        trx,
        f.cashier,
        f.writer.access,
        f.runtime,
        f.context,
        order.id,
      );
      return policy.resolveWithinTransaction(grant, trx);
    });
  return {
    ...f,
    policy,
    reservations,
    deliveryConfirm,
    cancel,
    cancelReason,
    policyInput: input,
    activateReservationPolicy: activate,
    resolveReservationPolicy: resolve,
    policyOrder: order,
  };
}
