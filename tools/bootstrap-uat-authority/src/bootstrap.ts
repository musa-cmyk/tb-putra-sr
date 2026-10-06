import { createHash, randomUUID } from 'node:crypto';
import type { Database, JsonValue } from '@tbpsr/database';
import { appendAuditLog, appendOutboxEvent, revokeAffectedUserSessions } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';

export const F1A_UAT_PERMISSIONS = [
  'master.brand.create',
  'master.brand.deactivate',
  'master.brand.read',
  'master.brand.update',
  'master.category.create',
  'master.category.deactivate',
  'master.category.read',
  'master.category.update',
  'master.product.create',
  'master.product.deactivate',
  'master.product.read',
  'master.product.update',
  'master.sku.create',
  'master.sku.deactivate',
  'master.sku.read',
  'master.sku.update',
  'master.sku_unit.create',
  'master.sku_unit.deactivate',
  'master.sku_unit.read',
  'master.sku_unit.update',
  'master.unit.create',
  'master.unit.deactivate',
  'master.unit.read',
  'master.unit.update',
] as const;

const ROLE_CODE = 'MASTER_DATA_ADMIN';
const ROLE_NAME = 'Master Data Administrator';
const SCOPE = 'BOOTSTRAP_UAT_AUTHORITY';
const KEY = 'f1a-master-data-admin-v1';
const ACTION = 'bootstrap.uat_authority.reconciled';
const permissionSet = new Set<string>(F1A_UAT_PERMISSIONS);
const resultSchema = z.object({
  company_id: z.uuid(),
  administrator_user_id: z.uuid(),
  role_id: z.uuid(),
  assignment_effective_from: z.string(),
  revoked_session_ids: z.array(z.uuid()),
  reauthentication_required: z.boolean(),
});

export interface UatAuthorityInput {
  companyCode: string;
  administratorUsername: string;
}

export async function bootstrapUatAuthority(
  db: Database,
  config: { appEnv: string },
  input: UatAuthorityInput,
): Promise<z.infer<typeof resultSchema> & { replayed: boolean }> {
  if (config.appEnv !== 'development') {
    throw new Error('Local pre-UAT authority bootstrap requires APP_ENV=development');
  }
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        company: input.companyCode,
        administrator: input.administratorUsername,
        role: ROLE_CODE,
        name: ROLE_NAME,
        permissions: F1A_UAT_PERMISSIONS,
      }),
    )
    .digest('hex');

  return db.transaction().execute(async (trx) => {
    const company = await sql<{ id: string }>`
      SELECT id FROM companies WHERE code=${input.companyCode} AND active=true
    `.execute(trx);
    const companyId = company.rows[0]?.id;
    if (!companyId) throw new Error('Approved local company was not found or is inactive');
    // Share the runtime IAM continuity lock; also serialize this one-shot job per company.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system-admin-continuity:${companyId}`},0))`.execute(
      trx,
    );
    const lockedCompany = await sql<{
      id: string;
    }>`SELECT id FROM companies WHERE id=${companyId} AND active=true FOR UPDATE`.execute(trx);
    if (!lockedCompany.rows[0]) throw new Error('Approved local company is inactive');
    const administrator = await sql<{ id: string }>`
      SELECT u.id FROM users u
      WHERE u.company_id=${companyId} AND u.username=${input.administratorUsername}
        AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
        AND EXISTS (
          SELECT 1 FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
          WHERE ur.company_id=u.company_id AND ur.user_id=u.id
            AND ur.effective_from<=statement_timestamp()
            AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
            AND r.code='SYSTEM_ADMIN' AND r.system_role=true AND r.active=true AND r.deleted_at IS NULL
        )
        AND EXISTS (
          SELECT 1 FROM user_scopes s WHERE s.company_id=u.company_id
            AND s.scope_type='COMPANY' AND s.scope_id=u.company_id AND s.effect='ALLOW'
            AND (s.user_id=u.id OR s.role_id IN (
              SELECT ur.role_id FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
              WHERE ur.company_id=u.company_id AND ur.user_id=u.id
                AND ur.effective_from<=statement_timestamp()
                AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
                AND r.active=true AND r.deleted_at IS NULL
            ))
        )
        AND NOT EXISTS (
          SELECT 1 FROM user_scopes s WHERE s.company_id=u.company_id AND s.scope_type='COMPANY'
            AND s.scope_id=u.company_id AND s.effect='DENY'
            AND (s.user_id=u.id OR s.role_id IN (
              SELECT ur.role_id FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
              WHERE ur.company_id=u.company_id AND ur.user_id=u.id
                AND ur.effective_from<=statement_timestamp()
                AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
                AND r.active=true AND r.deleted_at IS NULL
            ))
        )
      FOR UPDATE OF u
    `.execute(trx);
    const userId = administrator.rows[0]?.id;
    if (!userId)
      throw new Error(
        'Approved local administrator requires active SYSTEM_ADMIN and existing COMPANY ALLOW without DENY',
      );
    const permissions = await sql<{ id: string }>`
      SELECT id FROM permissions WHERE code=ANY(${[...F1A_UAT_PERMISSIONS]}::text[]) FOR SHARE
    `.execute(trx);
    if (permissions.rows.length !== F1A_UAT_PERMISSIONS.length) {
      throw new Error('The canonical F1-A permission catalog is incomplete');
    }
    const roles = await sql<{
      id: string;
      code: string;
      name: string;
      system_role: boolean;
      active: boolean;
      deleted_at: Date | null;
    }>`
      SELECT id,code,name,system_role,active,deleted_at FROM roles
      WHERE company_id=${companyId} AND (lower(code)=lower(${ROLE_CODE}) OR lower(name)=lower(${ROLE_NAME}))
      FOR UPDATE
    `.execute(trx);
    const existingRole = roles.rows[0];
    if (
      roles.rows.length > 1 ||
      (existingRole &&
        (existingRole.code !== ROLE_CODE ||
          existingRole.name !== ROLE_NAME ||
          existingRole.system_role ||
          !existingRole.active ||
          existingRole.deleted_at))
    ) {
      throw new Error('Conflicting MASTER_DATA_ADMIN role identity or state');
    }
    const roleId = existingRole?.id ?? randomUUID();
    const roleScopes = await sql<{
      role_id: string;
    }>`SELECT role_id FROM user_scopes WHERE company_id=${companyId} AND role_id=${roleId}`.execute(
      trx,
    );
    if (roleScopes.rows.length)
      throw new Error('MASTER_DATA_ADMIN must rely on existing user scope');
    const beforePermissions = await sql<{ code: string; effect: string }>`
      SELECT p.code,rp.effect FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
      WHERE rp.company_id=${companyId} AND rp.role_id=${roleId} ORDER BY p.code
    `.execute(trx);
    const exactPermissions =
      beforePermissions.rows.length === F1A_UAT_PERMISSIONS.length &&
      beforePermissions.rows.every((row) => permissionSet.has(row.code) && row.effect === 'ALLOW');
    const assignments = await sql<{
      effective_from: Date;
      effective_to: Date | null;
      current: boolean;
    }>`
      SELECT effective_from,effective_to,effective_from<=statement_timestamp() AS current FROM user_roles
      WHERE company_id=${companyId} AND user_id=${userId} AND role_id=${roleId}
        AND (effective_to IS NULL OR effective_to>statement_timestamp())
      FOR UPDATE
    `.execute(trx);
    if (
      assignments.rows.length > 1 ||
      assignments.rows.some((row) => !row.current || row.effective_to !== null)
    ) {
      throw new Error('Conflicting current or future MASTER_DATA_ADMIN assignment');
    }
    const denied = await sql<{ code: string }>`
      SELECT p.code FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
      JOIN role_permissions rp ON rp.company_id=r.company_id AND rp.role_id=r.id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.company_id=${companyId} AND ur.user_id=${userId} AND ur.role_id<>${roleId}
        AND ur.effective_from<=statement_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
        AND r.active=true AND r.deleted_at IS NULL AND rp.effect='DENY'
        AND p.code=ANY(${[...F1A_UAT_PERMISSIONS]}::text[])
    `.execute(trx);
    if (denied.rows.length)
      throw new Error('Existing effective F1-A DENY conflicts with local UAT authority');
    const prior = await sql<{ request_hash: string; response_json: JsonValue | null }>`
      SELECT request_hash,response_json FROM idempotency_keys
      WHERE company_id=${companyId} AND scope=${SCOPE} AND key_value=${KEY} FOR UPDATE
    `.execute(trx);
    if (prior.rows[0]) {
      const stored = resultSchema.parse(prior.rows[0].response_json);
      if (
        prior.rows[0].request_hash !== requestHash ||
        stored.company_id !== companyId ||
        stored.administrator_user_id !== userId ||
        stored.role_id !== roleId ||
        !exactPermissions ||
        assignments.rows[0]?.effective_from.toISOString() !== stored.assignment_effective_from
      ) {
        throw new Error(
          'Local UAT authority replay conflicts with approved input or persisted authority',
        );
      }
      return { ...stored, replayed: true };
    }
    const claimId = randomUUID();
    await sql`
      INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,expires_at,created_by)
      VALUES (${claimId},${companyId},${SCOPE},${KEY},${requestHash},TIMESTAMPTZ 'infinity',${userId})
    `.execute(trx);
    if (!existingRole) {
      await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by,updated_by) VALUES (${roleId},${companyId},${ROLE_CODE},${ROLE_NAME},false,${userId},${userId})`.execute(
        trx,
      );
    }
    if (!exactPermissions) {
      await sql`DELETE FROM role_permissions WHERE company_id=${companyId} AND role_id=${roleId}`.execute(
        trx,
      );
      await sql`
        INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${companyId},${roleId},id,'ALLOW',${userId} FROM permissions WHERE code=ANY(${[...F1A_UAT_PERMISSIONS]}::text[])
      `.execute(trx);
      if (existingRole) {
        await sql`UPDATE roles SET version_no=version_no+1,updated_at=now(),updated_by=${userId} WHERE company_id=${companyId} AND id=${roleId}`.execute(
          trx,
        );
      }
    }
    let assignment = assignments.rows[0];
    if (!assignment) {
      const inserted = await sql<{
        effective_from: Date;
        effective_to: Date | null;
        current: boolean;
      }>`
        INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
        VALUES (${companyId},${userId},${roleId},statement_timestamp(),${userId})
        RETURNING effective_from,effective_to,true AS current
      `.execute(trx);
      assignment = inserted.rows[0]!;
    }
    const changed = !exactPermissions || !assignments.rows.length;
    const affected = await sql<{ user_id: string }>`
      SELECT DISTINCT user_id FROM user_roles WHERE company_id=${companyId} AND role_id=${roleId}
        AND effective_from<=statement_timestamp() AND (effective_to IS NULL OR effective_to>statement_timestamp())
        AND (${!exactPermissions} OR user_id=${userId}) ORDER BY user_id
    `.execute(trx);
    const revoked: string[] = [];
    const requestId = `bootstrap:uat-authority:${companyId}`;
    if (changed) {
      for (const user of affected.rows) {
        revoked.push(
          ...(await revokeAffectedUserSessions(
            trx,
            { append: appendAuditLog },
            { append: appendOutboxEvent },
            {
              actor: { companyId, userId, requestId },
              userId: user.user_id,
              reason: 'LOCAL_PRE_UAT_F1A_AUTHORITY_CHANGED',
            },
          )),
        );
      }
    }
    const result = {
      company_id: companyId,
      administrator_user_id: userId,
      role_id: roleId,
      assignment_effective_from: assignment.effective_from.toISOString(),
      revoked_session_ids: revoked.sort(),
      reauthentication_required: changed,
    };
    const evidence = {
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      role_code: ROLE_CODE,
      role_name: ROLE_NAME,
      permissions: [...F1A_UAT_PERMISSIONS],
      ...result,
    };
    await appendAuditLog(trx, {
      companyId,
      actorUserId: userId,
      actorType: 'USER',
      action: ACTION,
      entityType: 'uat_authority_bootstrap',
      entityId: roleId,
      requestId,
      before: {
        role_created: !existingRole,
        permissions: beforePermissions.rows,
        assignment_present: assignments.rows.length === 1,
      },
      after: evidence,
    });
    await appendOutboxEvent(trx, {
      companyId,
      aggregateType: 'uat_authority_bootstrap',
      aggregateId: roleId,
      eventType: ACTION,
      requestId,
      payload: evidence,
    });
    await sql`
      UPDATE idempotency_keys SET resource_type='uat_authority_bootstrap',resource_id=${roleId},response_code=200,
        response_json=${JSON.stringify(result)}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${userId}
      WHERE id=${claimId}
    `.execute(trx);
    return { ...result, replayed: false };
  });
}
