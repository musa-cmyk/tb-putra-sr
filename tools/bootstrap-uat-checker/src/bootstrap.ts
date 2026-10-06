import { createHash, randomUUID } from 'node:crypto';
import {
  appendAuditLog,
  appendOutboxEvent,
  revokeAffectedUserSessions,
  type Database,
  type JsonValue,
} from '@tbpsr/database';
import { hashPassword, verifyPassword } from '@tbpsr/security';
import { sql } from 'kysely';
import { z } from 'zod';
import { assertLocalUatTarget } from './config.js';

export const CHECKER_PERMISSIONS = ['approval.action.create', 'approval.request.read'] as const;
const roleCode = 'CONVERSION_CHECKER';
const roleName = 'Conversion Checker';
const scope = 'BOOTSTRAP_UAT_CHECKER';
const key = 'f1a-conversion-checker-v1';
const resultSchema = z.object({
  company_id: z.uuid(),
  checker_user_id: z.uuid(),
  role_id: z.uuid(),
  assignment_effective_from: z.string(),
  role_version: z.number(),
  user_version: z.number(),
  revoked_session_ids: z.array(z.uuid()),
  reauthentication_required: z.boolean(),
});
export interface CheckerInput {
  companyCode: string;
  administratorUsername: string;
  checkerUsername: string;
  checkerPassword: string;
}
export interface CheckerConfig {
  nodeEnv?: string;
  appEnv: string;
  databaseUrl: string;
  password: { pepper: string; pepperId: string };
}

export async function bootstrapUatChecker(
  db: Database,
  config: CheckerConfig,
  input: CheckerInput,
) {
  assertLocalUatTarget(config.appEnv, config.databaseUrl, config.nodeEnv);
  if (
    !input.checkerUsername.trim() ||
    input.checkerUsername !== input.checkerUsername.trim() ||
    input.checkerUsername.toLowerCase() === input.administratorUsername.toLowerCase() ||
    input.checkerPassword.length < 16
  ) {
    throw new Error('Explicit independent checker identity and credential are required');
  }
  const requestHash = createHash('sha256')
    .update(
      JSON.stringify({
        company: input.companyCode,
        administrator: input.administratorUsername,
        checker: input.checkerUsername,
        roleCode,
        roleName,
        permissions: CHECKER_PERMISSIONS,
      }),
    )
    .digest('hex');
  return db.transaction().execute(async (trx) => {
    const company = await sql<{
      id: string;
    }>`SELECT id FROM companies WHERE code=${input.companyCode} AND active=true`.execute(trx);
    const companyId = company.rows[0]?.id;
    if (!companyId) throw new Error('Active approved company is required');
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system-admin-continuity:${companyId}`},0))`.execute(
      trx,
    );
    const lockedCompany =
      await sql`SELECT id FROM companies WHERE id=${companyId} AND active=true FOR UPDATE`.execute(
        trx,
      );
    if (!lockedCompany.rows.length) throw new Error('Active approved company is required');
    // A waiting transaction must evaluate authority after acquiring the lock;
    // transaction-start now() can predate a concurrent ceremony's assignment.
    const admin = await sql<{ id: string }>`SELECT u.id FROM users u
      WHERE u.company_id=${companyId} AND u.username=${input.administratorUsername}
      AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
        WHERE ur.company_id=u.company_id AND ur.user_id=u.id AND ur.effective_from<=statement_timestamp()
        AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp()) AND r.code='SYSTEM_ADMIN'
        AND r.system_role=true AND r.active=true AND r.deleted_at IS NULL)
      AND EXISTS(SELECT 1 FROM user_scopes s WHERE s.company_id=u.company_id AND s.user_id=u.id
        AND s.scope_type='COMPANY' AND s.scope_id=u.company_id AND s.effect='ALLOW')
      FOR UPDATE OF u`.execute(trx);
    const administratorId = admin.rows[0]?.id;
    if (!administratorId) throw new Error('Usable approved SYSTEM_ADMIN is required');
    const adminDenials =
      await sql`SELECT 1 FROM user_scopes s WHERE s.company_id=${companyId} AND s.effect='DENY'
      AND (s.user_id=${administratorId} OR s.role_id IN (SELECT ur.role_id FROM user_roles ur JOIN roles r
        ON r.id=ur.role_id AND r.company_id=ur.company_id WHERE ur.company_id=${companyId} AND ur.user_id=${administratorId}
        AND ur.effective_from<=statement_timestamp() AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp()) AND r.active=true AND r.deleted_at IS NULL))`.execute(
        trx,
      );
    if (adminDenials.rows.length)
      throw new Error('Administrator scope DENY conflicts with ceremony');
    const roles = await sql<{
      id: string;
      code: string;
      name: string;
      active: boolean;
      system_role: boolean;
      deleted_at: Date | null;
      version_no: number;
    }>`
      SELECT id,code,name,active,system_role,deleted_at,version_no FROM roles WHERE company_id=${companyId}
      AND (lower(code)=lower(${roleCode}) OR lower(name)=lower(${roleName})) FOR UPDATE`.execute(
      trx,
    );
    const role = roles.rows[0];
    if (
      roles.rows.length > 1 ||
      (role &&
        (role.code !== roleCode ||
          role.name !== roleName ||
          role.system_role ||
          !role.active ||
          role.deleted_at))
    )
      throw new Error('Conflicting checker role');
    const roleId = role?.id ?? randomUUID();
    const users = await sql<{
      id: string;
      username: string;
      password_hash: string | null;
      active: boolean;
      account_status: string;
      deleted_at: Date | null;
      version_no: number;
    }>`
      SELECT id,username,password_hash,active,account_status,deleted_at,version_no FROM users
      WHERE company_id=${companyId} AND lower(username)=lower(${input.checkerUsername}) FOR UPDATE`.execute(
      trx,
    );
    const user = users.rows[0];
    if (
      users.rows.length > 1 ||
      (user &&
        (user.id === administratorId ||
          user.username !== input.checkerUsername ||
          !user.active ||
          user.account_status !== 'ACTIVE' ||
          user.deleted_at ||
          !user.password_hash ||
          !(await verifyPassword(user.password_hash, input.checkerPassword, {
            [config.password.pepperId]: config.password.pepper,
          }))))
    )
      throw new Error('Conflicting checker identity or credential');
    const checkerId = user?.id ?? randomUUID();
    const catalog = await sql<{
      id: string;
    }>`SELECT id FROM permissions WHERE code=ANY(${[...CHECKER_PERMISSIONS]}::text[]) FOR SHARE`.execute(
      trx,
    );
    if (catalog.rows.length !== 2) throw new Error('Canonical checker catalog is incomplete');
    const permissions = await sql<{
      code: string;
      effect: string;
    }>`SELECT p.code,rp.effect FROM role_permissions rp
      JOIN permissions p ON p.id=rp.permission_id WHERE rp.company_id=${companyId} AND rp.role_id=${roleId} ORDER BY p.code`.execute(
      trx,
    );
    if (
      permissions.rows.some(
        (p) => p.effect !== 'ALLOW' || !CHECKER_PERMISSIONS.some((code) => code === p.code),
      )
    )
      throw new Error('Conflicting checker permission configuration');
    const exact = permissions.rows.length === 2;
    const otherAssignments = await sql`SELECT 1 FROM user_roles WHERE company_id=${companyId}
      AND (effective_to IS NULL OR effective_to>statement_timestamp())
      AND ((user_id=${checkerId} AND role_id<>${roleId}) OR (role_id=${roleId} AND user_id<>${checkerId}))`.execute(
      trx,
    );
    if (otherAssignments.rows.length)
      throw new Error('Checker requires a dedicated identity and role');
    const assignments = await sql<{
      effective_from: Date;
      effective_to: Date | null;
      current: boolean;
    }>`SELECT effective_from,effective_to,effective_from<=statement_timestamp() AS current
      FROM user_roles WHERE company_id=${companyId} AND user_id=${checkerId} AND role_id=${roleId}
      AND (effective_to IS NULL OR effective_to>statement_timestamp()) FOR UPDATE`.execute(trx);
    if (
      assignments.rows.length > 1 ||
      assignments.rows.some((a) => !a.current || a.effective_to !== null)
    )
      throw new Error('Conflicting current or future checker assignment');
    const scopes = await sql<{
      user_id: string | null;
      role_id: string | null;
      scope_type: string;
      scope_id: string;
      effect: string;
    }>`
      SELECT user_id,role_id,scope_type,scope_id,effect FROM user_scopes WHERE company_id=${companyId}
      AND (user_id=${checkerId} OR role_id=${roleId}) FOR UPDATE`.execute(trx);
    if (
      scopes.rows.length > 1 ||
      scopes.rows.some(
        (s) =>
          s.user_id !== checkerId ||
          s.role_id !== null ||
          s.scope_type !== 'COMPANY' ||
          s.scope_id !== companyId ||
          s.effect !== 'ALLOW',
      )
    )
      throw new Error('Conflicting checker scope including DENY');
    const prior = await sql<{
      request_hash: string;
      response_json: JsonValue | null;
    }>`SELECT request_hash,response_json FROM idempotency_keys
      WHERE company_id=${companyId} AND scope=${scope} AND key_value=${key} FOR UPDATE`.execute(
      trx,
    );
    if (prior.rows[0]) {
      const stored = resultSchema.parse(prior.rows[0].response_json);
      if (
        prior.rows[0].request_hash !== requestHash ||
        stored.checker_user_id !== checkerId ||
        stored.role_id !== roleId ||
        !exact ||
        scopes.rows.length !== 1 ||
        stored.assignment_effective_from !== assignments.rows[0]?.effective_from.toISOString() ||
        stored.role_version !== role?.version_no ||
        stored.user_version !== user?.version_no
      )
        throw new Error('Checker bootstrap replay authority drift');
      return { ...stored, reauthentication_required: false, replayed: true };
    }
    if (!user) {
      const hash = await hashPassword(
        input.checkerPassword,
        config.password.pepper,
        config.password.pepperId,
      );
      await sql`INSERT INTO users(id,company_id,username,password_hash,account_status,active,created_by)
        VALUES (${checkerId},${companyId},${input.checkerUsername},${hash},'ACTIVE',true,${administratorId})`.execute(
        trx,
      );
    }
    if (!role)
      await sql`INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES (${roleId},${companyId},${roleCode},${roleName},false,${administratorId})`.execute(
        trx,
      );
    if (!exact) {
      await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
        SELECT ${companyId},${roleId},id,'ALLOW',${administratorId} FROM permissions WHERE code=ANY(${[...CHECKER_PERMISSIONS]}::text[])
        ON CONFLICT (company_id,role_id,permission_id) DO NOTHING`.execute(trx);
      if (role)
        await sql`UPDATE roles SET version_no=version_no+1,updated_at=statement_timestamp(),updated_by=${administratorId} WHERE id=${roleId} AND company_id=${companyId}`.execute(
          trx,
        );
    }
    if (!assignments.rows.length)
      await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${checkerId},${roleId},statement_timestamp(),${administratorId})`.execute(
        trx,
      );
    if (!scopes.rows.length)
      await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${checkerId},'COMPANY',${companyId},'ALLOW',${administratorId})`.execute(
        trx,
      );
    const changed = !exact || !assignments.rows.length || !scopes.rows.length;
    const requestId = randomUUID();
    const revoked = changed
      ? await revokeAffectedUserSessions(
          trx,
          { append: appendAuditLog },
          { append: appendOutboxEvent },
          {
            actor: { companyId, userId: administratorId, requestId },
            userId: checkerId,
            reason: 'LOCAL_PRE_UAT_CHECKER_AUTHORITY_CHANGED',
          },
        )
      : [];
    const assignment = await sql<{
      effective_from: Date;
    }>`SELECT effective_from FROM user_roles WHERE company_id=${companyId}
      AND user_id=${checkerId} AND role_id=${roleId} AND effective_to IS NULL`.execute(trx);
    const result = {
      company_id: companyId,
      checker_user_id: checkerId,
      role_id: roleId,
      assignment_effective_from: assignment.rows[0]!.effective_from.toISOString(),
      role_version: (role?.version_no ?? 1) + (role && !exact ? 1 : 0),
      user_version: user?.version_no ?? 1,
      revoked_session_ids: revoked,
      reauthentication_required: changed,
    };
    const evidence = {
      ...result,
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      role_code: roleCode,
      permissions: [...CHECKER_PERMISSIONS],
    };
    await appendAuditLog(trx, {
      companyId,
      actorUserId: administratorId,
      actorType: 'USER',
      action: 'bootstrap.uat_checker.reconciled',
      entityType: 'uat_checker',
      entityId: checkerId,
      requestId,
      after: evidence,
    });
    await appendOutboxEvent(trx, {
      companyId,
      aggregateType: 'uat_checker',
      aggregateId: checkerId,
      eventType: 'bootstrap.uat_checker.reconciled',
      requestId,
      payload: evidence,
    });
    await sql`INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,response_code,response_json,resource_type,resource_id,expires_at,created_by)
      VALUES (${randomUUID()},${companyId},${scope},${key},${requestHash},200,${JSON.stringify(result)}::jsonb,'uat_checker',${checkerId},TIMESTAMPTZ 'infinity',${administratorId})`.execute(
      trx,
    );
    return { ...result, replayed: false };
  });
}
