import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '@tbpsr/database';
import { salesManualPriceFixture } from './sales-manual-price.fixture.js';
import { SalesManualLimitReadService } from '../../src/modules/sales/sales-manual-limit-read.service.js';

export async function salesLimitUiFixture(db: Database) {
  const f = await salesManualPriceFixture(db); // ownership guard sebelum seluruh penulisan fixture
  const managerRole = randomUUID();
  await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES(${managerRole},${f.company},'SYNTHETIC_LIMIT_MANAGER','Pengelola batas sintetis',${f.actor.userId})`.execute(
    db,
  );
  await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${managerRole},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('pricing.manual_limit.manage','approval.request.read')`.execute(
    db,
  );
  const manager = async (global = true) => {
    const actor = await f.newManualActor([managerRole]);
    if (global) {
      await sql`DELETE FROM user_scopes WHERE company_id=${f.company} AND user_id=${actor.userId}`.execute(
        db,
      );
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${actor.userId},'COMPANY',${f.company},'ALLOW',${f.actor.userId})`.execute(
        db,
      );
    }
    return actor;
  };
  const branch2 = randomUUID();
  await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES(${branch2},${f.company},'LIMIT_BRANCH_OTHER','Cabang batas sintetis lain','{}',${f.actor.userId})`.execute(
    db,
  );
  return {
    ...f,
    managerRole,
    manager: await manager(),
    branchManager: await manager(false),
    newLimitManager: manager,
    limitBranch2: branch2,
    limitReader: new SalesManualLimitReadService(f.limits),
  };
}
