import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesOnlyFixture } from './sales-only.fixture.js';
import {
  SalesManualLimitService,
  SALES_LIMIT_ACTIVATE,
  SALES_LIMIT_DEACTIVATE,
  type SalesLimitRow,
} from '../../src/modules/sales/sales-manual-limit.service.js';
import { SalesManualLimitApprovalAdapter } from '../../src/modules/sales/sales-manual-limit-approval.adapter.js';
import { salesManualPermissions } from '../../src/modules/sales/sales-manual-permissions.js';
import { authorizeSalesDraftGrant } from '../../src/modules/sales/sales-draft-authority.js';

export async function salesCombinedLimitFixture(db: Database) {
  const run = process.env.LOCAL024_RUN,
    address = process.env.PRICING_TEST_DATABASE_URL;
  if (
    !run ||
    !/^\d{17}_[a-f0-9]{6}$/.test(run) ||
    !address ||
    process.env.PRICING_TEST_DISPOSABLE !== 'true'
  )
    throw Error('Fixture allowance memerlukan target sintetis eksplisit.');
  const url = new URL(address);
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.pathname !== '/pricing_test_local024_' + run
  )
    throw Error('Alamat fixture allowance tidak sesuai.');
  const row = (
    await sql<{
      name: string;
      marker: string | null;
    }>`SELECT current_database() name,shobj_description(oid,'pg_database') marker FROM pg_database WHERE datname=current_database()`.execute(
      db,
    )
  ).rows[0]!;
  const marker = JSON.parse(row.marker ?? 'null') as { purpose?: string; run?: string } | null;
  if (
    row.name !== url.pathname.slice(1) ||
    marker?.purpose !== 'local024-draft-disposable' ||
    marker.run !== run
  )
    throw Error('Ownership fixture allowance tidak sesuai.');
  const beforeGrants = (
    await sql<{
      n: string;
    }>`SELECT count(*)::text n FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE p.code IN (${sql.join(Object.values(salesManualPermissions))})`.execute(
      db,
    )
  ).rows[0]!.n;
  const f = await salesOnlyFixture(db);
  // Hanya dataset disposable yang dibuktikan di atas. Tidak menjadi seed/migration,
  // tidak menyentuh role/user usaha. Kasir belum memperoleh izin override.
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
    SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code=${salesManualPermissions.LIMIT_MANAGE}`.execute(
    db,
  );
  // Adversarial: maker fixture juga memegang role step, tetapi tetap tidak boleh self-approve.
  await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
    VALUES(${f.company},${f.actor.userId},${f.checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
    db,
  );
  const limits = new SalesManualLimitService(db, f.service, f.runtime);
  new SalesManualLimitApprovalAdapter(f.registry, limits).onModuleInit();
  const policyIds: Record<string, string> = {};
  for (const action of [SALES_LIMIT_ACTIVATE, SALES_LIMIT_DEACTIVATE]) {
    const id = randomUUID();
    policyIds[action] = id;
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES(${id},${f.company},'pricing',${action},'COMPANY',${f.company},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by)
      VALUES(${randomUUID()},${f.company},${id},1,${f.checkerRole},1,false,${f.actor.userId})`.execute(
      db,
    );
  }
  const draft = await f.writer.create(f.cashier, randomUUID(), f.draftInput(), f.context);
  const resolve = () =>
    db.transaction().execute(async (trx) => {
      const grant = await authorizeSalesDraftGrant(
        trx,
        f.cashier,
        f.writer.access,
        f.runtime,
        f.context,
        draft.id,
        true,
      );
      return limits.resolveWithinTransaction(grant, trx);
    });
  const activate = async (row: SalesLimitRow) => {
    const request = await limits.propose(
      f.actor,
      randomUUID(),
      row.id,
      row.version_no,
      true,
      'Aktivasi limit sintetis',
      f.requests,
    );
    const result = await f.actions.record(f.checker, request.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    return {
      request,
      result,
      row: await db.transaction().execute((trx) => limits.row(trx, f.actor, row.id)),
    };
  };
  return {
    ...f,
    limits,
    limitPolicies: policyIds,
    limitDraft: draft,
    resolveLimit: resolve,
    activateLimit: activate,
    beforeLimitFixtureGrants: beforeGrants,
  };
}
