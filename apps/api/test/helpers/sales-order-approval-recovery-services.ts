import { deliveryRecoveryServices } from './sales-delivery-recovery-services.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import { SalesOrderApprovalService } from '../../src/modules/sales/sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from '../../src/modules/sales/sales-order-approval.adapter.js';
import { SalesConfirmService } from '../../src/modules/sales/sales-confirm.service.js';

// Rehidrasi dari database milik run; tidak menjalankan fixture, seed, grant atau membawa JWT.
export async function salesApprovalRecoveryServices(
  address: string,
  run: string,
  outbox = new OutboxService(),
) {
  const base = await deliveryRecoveryServices(address, run, outbox),
    c = base.confirm;
  try {
    const manual = c.manual!.service,
      registry = new ApprovalSubjectAdapterRegistry(),
      access = manual.pricing.access;
    const requests = new ApprovalRequestService(
        base.database,
        registry,
        access,
        c.idempotency,
        c.audit,
        outbox,
      ),
      actions = new ApprovalActionService(
        base.database,
        registry,
        access,
        c.idempotency,
        c.audit,
        outbox,
      );
    const approvals = new SalesOrderApprovalService(manual, requests, c.reservations!);
    new SalesOrderApprovalAdapter(registry, approvals).onModuleInit();
    const confirm = new SalesConfirmService(
      base.database,
      c.pricing,
      c.runtime,
      c.audit,
      outbox,
      c.idempotency,
      c.manual,
      c.reservations,
      approvals,
    );
    return { ...base, confirm, approvals, actions };
  } catch (e) {
    await base.close();
    throw e;
  }
}
