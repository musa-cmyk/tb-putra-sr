import { createHash, randomUUID } from 'node:crypto';
import type { TenantBootstrapConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { hashPassword, normalizeHostname, verifyPassword } from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';

type BootstrapConfig = Pick<TenantBootstrapConfig, 'appEnv' | 'password'>;

export const F0A_BOOTSTRAP_PERMISSIONS = [
  'admin.permission.read',
  'admin.user.create',
  'admin.user.read',
  'admin.user.update',
  'admin.user.deactivate',
  'admin.role.create',
  'admin.role.read',
  'admin.role.update',
  'admin.role.deactivate',
  'admin.user_role.read',
  'admin.user_role.assign',
  'admin.user_role.revoke',
  'admin.user_scope.read',
  'admin.user_scope.assign',
  'admin.user_scope.revoke',
  'admin.role_permission.manage',
  'admin.user_session.revoke',
  'admin.approval_policy.create',
  'admin.approval_policy.read',
  'admin.approval_policy.update',
  'admin.approval_policy.deactivate',
  'audit.read',
  'public.hostname.manage',
] as const;

export interface BootstrapTenantInput {
  companyCode: string;
  companyName: string;
  administratorUsername: string;
  administratorEmail: string | null;
  administratorPassword: string;
  operationsHostname: string;
}

export interface BootstrapTenantResult {
  company_id: string;
  administrator_user_id: string;
  operations_hostname: string;
  replayed: boolean;
}

function stable(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
    .join(',')}}`;
}

async function replayExisting(
  trx: Transaction<DatabaseSchema>,
  config: BootstrapConfig,
  input: BootstrapTenantInput,
  companyId: string,
  hostname: string,
): Promise<BootstrapTenantResult> {
  const selected = await sql<{
    company_name: string;
    user_id: string;
    username: string;
    email: string | null;
    password_hash: string | null;
    hostname: string;
    permission_count: number;
    assignment_count: number;
    scope_count: number;
  }>`
    SELECT c.name AS company_name,u.id AS user_id,u.username,u.email,u.password_hash,h.hostname,
           (SELECT count(*)::int FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id
             WHERE rp.company_id=c.id AND rp.role_id=r.id AND rp.effect='ALLOW'
               AND p.code=ANY(${[...F0A_BOOTSTRAP_PERMISSIONS]}::text[])) AS permission_count,
           (SELECT count(*)::int FROM user_roles ur WHERE ur.company_id=c.id AND ur.user_id=u.id
             AND ur.role_id=r.id AND ur.effective_from<=now()
             AND (ur.effective_to IS NULL OR ur.effective_to>now())) AS assignment_count,
           (SELECT count(*)::int FROM user_scopes us WHERE us.company_id=c.id AND us.user_id=u.id
             AND us.role_id IS NULL AND us.scope_type='COMPANY' AND us.scope_id=c.id
             AND us.effect='ALLOW') AS scope_count
    FROM companies c
    JOIN users u ON u.company_id=c.id AND lower(u.username)=lower(${input.administratorUsername})
      AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
    JOIN roles r ON r.company_id=c.id AND r.code='SYSTEM_ADMIN' AND r.system_role=true
      AND r.active=true AND r.deleted_at IS NULL
    JOIN company_hostnames h ON h.company_id=c.id AND h.hostname=${hostname}
      AND h.site_type='OPERATIONS' AND h.hostname_type='PRIMARY'
      AND h.verification_status='VERIFIED' AND h.active=true AND h.deleted_at IS NULL
    WHERE c.id=${companyId} AND c.active=true
  `.execute(trx);
  const row = selected.rows[0];
  const passwordMatches = row?.password_hash
    ? await verifyPassword(row.password_hash, input.administratorPassword, {
        [config.password.pepperId]: config.password.pepper,
      })
    : false;
  if (
    !row ||
    row.company_name !== input.companyName ||
    row.username !== input.administratorUsername ||
    row.email !== input.administratorEmail ||
    !passwordMatches ||
    row.permission_count !== F0A_BOOTSTRAP_PERMISSIONS.length ||
    row.assignment_count !== 1 ||
    row.scope_count !== 1
  ) {
    throw new Error(
      'Bootstrap identity already exists but does not exactly match the approved BOOTSTRAP_SEED contract',
    );
  }
  return {
    company_id: companyId,
    administrator_user_id: row.user_id,
    operations_hostname: row.hostname,
    replayed: true,
  };
}

export async function bootstrapTenant(
  db: Database,
  config: BootstrapConfig,
  input: BootstrapTenantInput,
): Promise<BootstrapTenantResult> {
  if (config.appEnv === 'production') {
    throw new Error(
      'Production bootstrap ceremony is outside F0-A and must be explicitly approved before use',
    );
  }
  const hostname = normalizeHostname(input.operationsHostname, config.appEnv);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bootstrap:${input.companyCode}`},0))`.execute(
      trx,
    );
    const existing = await sql<{ id: string }>`
      SELECT id FROM companies WHERE code=${input.companyCode} FOR UPDATE
    `.execute(trx);
    if (existing.rows[0]) {
      return replayExisting(trx, config, input, existing.rows[0].id, hostname);
    }
    const permissionCount = await sql<{ count: number }>`
      SELECT count(*)::int AS count FROM permissions
      WHERE code=ANY(${[...F0A_BOOTSTRAP_PERMISSIONS]}::text[])
    `.execute(trx);
    if (permissionCount.rows[0]?.count !== F0A_BOOTSTRAP_PERMISSIONS.length) {
      throw new Error('The canonical F0-A permission catalog is incomplete');
    }

    const companyId = randomUUID();
    const userId = randomUUID();
    const roleId = randomUUID();
    const hostnameId = randomUUID();
    const passwordHash = await hashPassword(
      input.administratorPassword,
      config.password.pepper,
      config.password.pepperId,
    );
    await sql`INSERT INTO companies(id,code,name,created_by) VALUES (${companyId},${input.companyCode},${input.companyName},NULL)`.execute(
      trx,
    );
    await sql`
      INSERT INTO users(id,company_id,username,email,password_hash,account_status,active,created_by)
      VALUES (${userId},${companyId},${input.administratorUsername},${input.administratorEmail},
        ${passwordHash},'ACTIVE',true,${userId})
    `.execute(trx);
    await sql`UPDATE companies SET created_by=${userId},updated_by=${userId} WHERE id=${companyId}`.execute(
      trx,
    );
    await sql`
      INSERT INTO roles(id,company_id,code,name,system_role,created_by)
      VALUES (${roleId},${companyId},'SYSTEM_ADMIN','System Administrator',true,${userId})
    `.execute(trx);
    await sql`
      INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
      VALUES (${companyId},${userId},${roleId},now(),${userId})
    `.execute(trx);
    await sql`
      INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
      SELECT ${companyId},${roleId},id,'ALLOW',${userId} FROM permissions
      WHERE code=ANY(${[...F0A_BOOTSTRAP_PERMISSIONS]}::text[])
    `.execute(trx);
    await sql`
      INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES (${companyId},${userId},'COMPANY',${companyId},'ALLOW',${userId})
    `.execute(trx);
    await sql`
      INSERT INTO company_hostnames(
        id,company_id,hostname,site_type,hostname_type,verification_status,is_primary,
        verification_method,verified_at,verified_by,created_by
      ) VALUES (
        ${hostnameId},${companyId},${hostname},'OPERATIONS','PRIMARY','VERIFIED',true,
        'STAGING_SYSTEM',now(),${userId},${userId}
      )
    `.execute(trx);

    const auditId = randomUUID();
    const requestId = `bootstrap:${companyId}`;
    const occurredAt = new Date().toISOString();
    const after = {
      seed_class: 'BOOTSTRAP_SEED',
      company_code: input.companyCode,
      administrator_user_id: userId,
      operations_hostname: hostname,
    } satisfies Record<string, JsonValue>;
    const entryHash = createHash('sha256')
      .update(
        stable({
          id: auditId,
          company_id: companyId,
          actor_user_id: userId,
          actor_type: 'USER',
          action: 'bootstrap.tenant.created',
          entity_type: 'company',
          entity_id: companyId,
          request_id: requestId,
          occurred_at: occurredAt,
          branch_id: null,
          reason_code_id: null,
          ip_hash: null,
          prev_hash: null,
          before_json: null,
          after_json: after,
        }),
      )
      .digest('hex');
    await sql`
      INSERT INTO audit_logs(
        id,company_id,occurred_at,actor_user_id,actor_type,action,entity_type,entity_id,
        after_json,request_id,entry_hash
      ) VALUES (
        ${auditId},${companyId},${occurredAt},${userId},'USER','bootstrap.tenant.created',
        'company',${companyId},${JSON.stringify(after)}::jsonb,${requestId},${entryHash}
      )
    `.execute(trx);
    const eventId = randomUUID();
    const payload = {
      ...after,
      event_id: eventId,
      request_id: requestId,
      correlation_id: requestId,
      causation_id: requestId,
    } satisfies Record<string, JsonValue>;
    await sql`
      INSERT INTO outbox_events(
        id,company_id,occurred_at,aggregate_type,aggregate_id,event_type,payload_json
      ) VALUES (
        ${eventId},${companyId},now(),'company',${companyId},'bootstrap.tenant.created',
        ${JSON.stringify(payload)}::jsonb
      )
    `.execute(trx);
    return {
      company_id: companyId,
      administrator_user_id: userId,
      operations_hostname: hostname,
      replayed: false,
    };
  });
}
