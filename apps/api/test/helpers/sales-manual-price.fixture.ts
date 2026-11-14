import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesCombinedLimitFixture } from './sales-combined-limit.fixture.js';
import { salesManualPermissions } from '../../src/modules/sales/sales-manual-permissions.js';
import {
  SalesManualPriceService,
  SALES_MANUAL_ACTION,
} from '../../src/modules/sales/sales-manual-price.service.js';
import { SalesManualPriceApprovalAdapter } from '../../src/modules/sales/sales-manual-price-approval.adapter.js';
import { salesManualReasonModule } from '../../src/modules/sales/sales-manual-evidence-read.service.js';
import { ApprovalReadService } from '../../src/modules/approvals/approval-read.service.js';
import type { AttachmentEvidencePort } from '../../src/modules/files-reporting/attachment-evidence.js';

export async function salesManualPriceFixture(
  db: Database,
  files?: (base: Awaited<ReturnType<typeof salesCombinedLimitFixture>>) => AttachmentEvidencePort,
) {
  // Helper konfigurasi memeriksa loopback/name/purpose/run sebelum menulis fixture.
  const f = await salesCombinedLimitFixture(db);
  for (const [role, codes] of [
    [f.cashierRole, [salesManualPermissions.PRICE_OVERRIDE, 'approval.request.read']],
    [f.checkerRole, [salesManualPermissions.BELOW_MINIMUM_APPROVE]],
  ] as const) {
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${f.company},${role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN (${sql.join(codes)}) ON CONFLICT DO NOTHING`.execute(
      db,
    );
  }
  // Skenario adversarial lokal: maker juga anggota role step, independensi tetap wajib.
  await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
    VALUES(${f.company},${f.cashier.userId},${f.checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  const manual = new SalesManualPriceService(db, f.writer.pricing, f.limits, f.runtime, files?.(f));
  new SalesManualPriceApprovalAdapter(f.registry, manual).onModuleInit();
  const policy = randomUUID();
  await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
    VALUES(${policy},${f.company},'sales',${SALES_MANUAL_ACTION},'COUNTER',${f.counter},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
    VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
    db,
  );
  const from = new Date(Date.now() + 6000).toISOString();
  const limit = await f.limits.create(f.actor, randomUUID(), {
    scope_type: 'COMPANY',
    scope_id: f.company,
    allowance_amount: '5.00',
    effective_from: from,
    effective_to: null,
    reason: 'Allowance sintetis manual price',
  });
  const cap = await f.activateLimit(limit);
  const wait = new Date(from).getTime() - Date.now() + 25;
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  const reason = randomUUID();
  await sql`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,created_by)
    VALUES(${reason},${f.company},${salesManualReasonModule},'DEMO_MANUAL_PRICE','Alasan perubahan harga sintetis',true,${f.actor.userId})`.execute(
    db,
  );
  const newActor = async (
    roles: readonly string[] = [f.cashierRole],
    warehouse = f.warehouse,
    counter = f.counter,
  ) => {
    const actor = {
      ...f.cashier,
      userId: randomUUID(),
      sessionId: randomUUID(),
      requestId: randomUUID(),
    };
    await sql`INSERT INTO users(id,company_id,username,account_status,created_by) VALUES(${actor.userId},${f.company},${actor.userId},'ACTIVE',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,
      selected_branch_id,selected_warehouse_id,selected_counter_id,created_by) VALUES(${actor.sessionId},${f.company},${actor.userId},'OPERATIONS_WEB',now(),now(),
      now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${f.branch},${warehouse},${counter},${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${actor.userId},'BRANCH',${f.branch},'ALLOW',${f.actor.userId})`.execute(
      db,
    );
    for (const role of roles)
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${actor.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
        db,
      );
    return actor;
  };
  const denyRole = async (permission: string) => {
    const role = randomUUID();
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},${'DENY_' + role},'Role DENY sintetis',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'DENY',${f.actor.userId} FROM permissions WHERE code=${permission}`.execute(
      db,
    );
    return role;
  };
  return {
    ...f,
    manual,
    manualReason: reason,
    manualPolicy: policy,
    manualCap: cap.row,
    approvals: new ApprovalReadService(db, f.registry, f.writer.access),
    newManualActor: newActor,
    newDenyRole: denyRole,
  };
}
