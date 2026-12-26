import { randomUUID } from 'node:crypto';
import type { OperationsBootstrapConfig } from '@tbpsr/config';
import type { Database, JsonValue } from '@tbpsr/database';
import { appendAuditLog, appendOutboxEvent, revokeAffectedUserSessions } from '@tbpsr/database';
import { sql } from 'kysely';
import { resolveOperationsBootstrapActor } from './bootstrap.js';

// SETUP-03 (Owner decision 2026-11-19, DEMO-B3c): in a new store the Owner account holds every
// work permission, so it can create the cashier, warehouse and checker roles itself without a
// technician. F0-A stays intact: the Owner can still only grant what it holds. Policy steps keep
// allow_self_approval=false; the Owner puts own requests into effect through the permission
// approval.owner.direct, with a written reason (OWNER-DIRECT-01, Owner decision 2026-12-26).
//
// The Owner is the store's bootstrap SYSTEM_ADMIN. One system role BUSINESS_OWNER receives an ALLOW
// row for every permission in the catalog that the role does not have yet; a row someone set for
// this role on purpose (also a DENY) is never changed. Re-running adds only permissions that were
// added to the catalog since, so the Owner keeps "all work permissions" after an update.
// Any change is written to audit and outbox and ends the Owner's open sessions (F0-A: a role
// change revokes that user's sessions).

type Config = Pick<OperationsBootstrapConfig, 'appEnv'>;

export const OWNER_ROLE_CODE = 'BUSINESS_OWNER';
export const OWNER_ROLE_NAME = 'Pemilik toko (semua izin kerja)';
const EVENT = 'bootstrap.owner_authority.granted';

export interface OwnerAuthorityResult {
  company_id: string;
  owner_user_id: string;
  role_id: string;
  role_created: boolean;
  permissions_added: number;
  assigned: boolean;
}

export async function bootstrapOwnerAuthority(
  db: Database,
  config: Config,
  input: { companyCode: string; actorUsername: string },
): Promise<OwnerAuthorityResult> {
  if (config.appEnv === 'production') {
    throw new Error(
      'Production owner authority is not approved; use an approved production configuration/import ceremony',
    );
  }
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bootstrap:owner:${input.companyCode}`},0))`.execute(
      trx,
    );
    const company = (
      await sql<{ id: string }>`SELECT id FROM companies
        WHERE code=${input.companyCode} AND active=true FOR SHARE`.execute(trx)
    ).rows[0];
    if (!company) throw new Error('Target company for owner authority was not found');
    const companyId = company.id;
    const ownerId = await resolveOperationsBootstrapActor(trx, companyId, input.actorUsername);

    let role = (
      await sql<{ id: string; system_role: boolean; active: boolean; deleted: boolean }>`
        SELECT id,system_role,active,(deleted_at IS NOT NULL) AS deleted FROM roles
        WHERE company_id=${companyId} AND code=${OWNER_ROLE_CODE} FOR UPDATE`.execute(trx)
    ).rows[0];
    if (role && (!role.system_role || !role.active || role.deleted))
      throw new Error('Existing BUSINESS_OWNER role is not an active system role');
    let roleCreated = false;
    if (!role) {
      const id = (
        await sql<{
          id: string;
        }>`INSERT INTO roles(id,company_id,code,name,system_role,created_by,updated_by)
          VALUES(${randomUUID()},${companyId},${OWNER_ROLE_CODE},${OWNER_ROLE_NAME},true,${ownerId},${ownerId})
          RETURNING id`.execute(trx)
      ).rows[0]!.id;
      role = { id, system_role: true, active: true, deleted: false };
      roleCreated = true;
    }

    const added = await sql<{ code: string }>`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${role.id},p.id,'ALLOW',${ownerId} FROM permissions p
      WHERE NOT EXISTS(SELECT 1 FROM role_permissions rp
        WHERE rp.company_id=${companyId} AND rp.role_id=${role.id} AND rp.permission_id=p.id)
      RETURNING (SELECT code FROM permissions WHERE id=permission_id) AS code`.execute(trx);

    const current = await sql<{ n: number }>`SELECT count(*)::int AS n FROM user_roles
      WHERE company_id=${companyId} AND user_id=${ownerId} AND role_id=${role.id}
        AND effective_from<=statement_timestamp()
        AND (effective_to IS NULL OR effective_to>statement_timestamp())`.execute(trx);
    const assigned = (current.rows[0]?.n ?? 0) === 0;
    if (assigned)
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES(${companyId},${ownerId},${role.id},statement_timestamp(),${ownerId})`.execute(trx);

    const result: OwnerAuthorityResult = {
      company_id: companyId,
      owner_user_id: ownerId,
      role_id: role.id,
      role_created: roleCreated,
      permissions_added: added.rows.length,
      assigned,
    };
    if (roleCreated || assigned || added.rows.length) {
      const requestId = `bootstrap:owner:${companyId}`;
      const evidence = {
        ...result,
        permission_codes: added.rows.map((row) => row.code).sort(),
      } satisfies Record<string, JsonValue>;
      await appendAuditLog(trx, {
        companyId,
        actorUserId: ownerId,
        actorType: 'USER',
        action: EVENT,
        entityType: 'role',
        entityId: role.id,
        requestId,
        after: evidence,
      });
      await appendOutboxEvent(trx, {
        companyId,
        aggregateType: 'role',
        aggregateId: role.id,
        eventType: EVENT,
        requestId,
        payload: { role_id: role.id, owner_user_id: ownerId, permissions_added: added.rows.length },
      });
      await revokeAffectedUserSessions(
        trx,
        { append: appendAuditLog },
        { append: appendOutboxEvent },
        {
          actor: { companyId, userId: ownerId, requestId },
          userId: ownerId,
          reason: 'OWNER_AUTHORITY_CHANGED',
        },
      );
    }
    return result;
  });
}
