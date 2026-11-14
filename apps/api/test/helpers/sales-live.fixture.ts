import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { pricingFixture } from './pricing.fixture.js';
import {
  SalesRuntimeActivationService,
  SALES_RUNTIME_ACTIVATE,
  SALES_RUNTIME_DEACTIVATE,
} from '../../src/modules/sales/sales-runtime-activation.service.js';
import { SalesRuntimeActivationAdapter } from '../../src/modules/sales/sales-runtime-activation.adapter.js';

type Base = Awaited<ReturnType<typeof pricingFixture>>;

/** SIP-05: activates the business sales runtime through maker (actor) + independent checker. */
export async function activateSalesLive(f: Base, prefixes = { order: 'SO', invoice: 'INV' }) {
  const service = new SalesRuntimeActivationService(f.db, f.service);
  new SalesRuntimeActivationAdapter(f.registry, service).onModuleInit();
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
    SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions
    WHERE code='sales.runtime.configure' ON CONFLICT DO NOTHING`.execute(f.db);
  for (const action of [SALES_RUNTIME_ACTIVATE, SALES_RUNTIME_DEACTIVATE]) {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${id},${f.company},'sales',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      f.db,
    );
  }
  const from = new Date(Date.now() + 1000).toISOString();
  const draft = await service.create(f.actor, randomUUID(), {
    mode: 'LIVE',
    calculation_profile: 'NO_TAX_ROUND_100',
    order_prefix: prefixes.order,
    invoice_prefix: prefixes.invoice,
    effective_from: from,
    reason: 'Aktivasi sintetis untuk pengujian',
  });
  const request = (await service.propose(
    f.actor,
    randomUUID(),
    draft.id,
    1,
    true,
    'Aktivasi sintetis',
    f.requests,
  )) as { id: string };
  await f.actions.record(f.checker, request.id, randomUUID(), {
    action: 'APPROVE',
    expectedVersion: 1,
  });
  const wait = new Date(from).getTime() - Date.now() + 20;
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  const deactivate = async () => {
    const row = await f.db.transaction().execute((trx) => service.row(trx, f.actor, draft.id));
    const off = (await service.propose(
      f.actor,
      randomUUID(),
      draft.id,
      row.version_no,
      false,
      'Penonaktifan sintetis',
      f.requests,
    )) as { id: string };
    await f.actions.record(f.checker, off.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
  };
  return { service, id: draft.id, deactivate };
}
