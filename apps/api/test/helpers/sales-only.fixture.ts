import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesDraftFixture } from './sales-draft.fixture.js';
import { SalesPosLookupService } from '../../src/modules/sales/sales-pos-lookup.service.js';
import { ReferenceMasterService } from '../../src/modules/reference-master/reference-master.service.js';
import {
  SkuUnitApprovalAdapter,
  SKU_UNIT_CREATE_ACTION,
} from '../../src/modules/reference-master/sku-unit-approval.adapter.js';
import { SkuUnitConversionService } from '../../src/modules/reference-master/sku-unit-conversion.service.js';

export async function salesOnlyFixture(db: Database, options: { live?: boolean } = {}) {
  const f = await salesDraftFixture(db, options),
    role = randomUUID();
  const actor = {
    ...f.actor,
    userId: randomUUID(),
    sessionId: randomUUID(),
    requestId: randomUUID(),
  };
  await sql`INSERT INTO users(id,company_id,username,account_status,created_by) VALUES(${actor.userId},${f.company},${actor.userId},'ACTIVE',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO user_sessions(id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,absolute_expires_at,csrf_token_hash,selected_branch_id,selected_warehouse_id,selected_counter_id,created_by)
    VALUES(${actor.sessionId},${f.company},${actor.userId},'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '2 hours',${'0'.repeat(64)},${f.branch},${f.warehouse},${f.counter},${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${role},${f.company},'CASHIER_SALES_ONLY','Kasir sintetis Sales saja',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${actor.userId},${role},now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('sales.order.read','sales.order.create','sales.order.update')`.execute(
    db,
  );
  await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${actor.userId},'BRANCH',${f.branch},'ALLOW',${f.actor.userId})`.execute(
    db,
  );
  const lookup = new SalesPosLookupService(db, f.writer.access, f.runtime, f.writer.pricing);
  return { ...f, cashier: actor, cashierRole: role, lookup };
}

// Alternatif dibuat lewat persetujuan canonical; hak kasir tidak ditambah.
export async function salesOnlyAlternate(
  f: Awaited<ReturnType<typeof salesOnlyFixture>>,
  input = {
    code: 'DUA-MTR',
    name: 'Dua meter sintetis',
    conversion_to_base: '2.00000000',
  },
) {
  const unit = await new ReferenceMasterService(f.db, f.audit, f.idempotency, f.outbox).create(
    'unit',
    f.actor,
    randomUUID(),
    { code: input.code, name: input.name, dimension: 'LENGTH', decimal_scale: 4 },
  );
  new SkuUnitApprovalAdapter(f.registry).onModuleInit();
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code='master.sku_unit.create' ON CONFLICT DO NOTHING`.execute(
    f.db,
  );
  const policy = randomUUID();
  await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${policy},${f.company},'master',${SKU_UNIT_CREATE_ACTION},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
    f.db,
  );
  await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${policy},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
    f.db,
  );
  const version = (
    await sql<{
      version_no: number;
    }>`SELECT version_no FROM product_skus WHERE company_id=${f.company} AND id=${f.draftSku.id}`.execute(
      f.db,
    )
  ).rows[0]!.version_no;
  const from = new Date(Date.now() + 4000).toISOString();
  const request = await new SkuUnitConversionService(f.db, f.requests).proposeCreate(
    f.actor,
    randomUUID(),
    f.draftSku.id,
    {
      unit_id: unit.id,
      conversion_to_base: input.conversion_to_base,
      allow_sales: true,
      allow_purchase: true,
      effective_from: from,
      expected_version: version,
    },
  );
  await f.actions.record(f.checker, request.id, randomUUID(), {
    action: 'APPROVE',
    expectedVersion: 1,
  });
  const wait = new Date(from).getTime() - Date.now() + 20;
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  return unit;
}
