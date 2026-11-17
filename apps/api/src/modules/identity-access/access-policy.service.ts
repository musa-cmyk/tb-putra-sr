import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';

export interface EffectiveScope {
  source: 'USER' | 'ROLE';
  source_id: string;
  scope_type: 'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER';
  scope_id: string;
  effect: 'ALLOW' | 'DENY';
}

type DatabaseExecutor = Database | Transaction<DatabaseSchema>;
// Pembacaan policy memakai identity pengguna; validasi sesi tetap milik command.
// Diperlukan untuk memeriksa eligibility checker historis tanpa membuat sesi palsu.
export type PolicyIdentity = Pick<ActorContext, 'companyId' | 'userId'>;

// PostgreSQL UUID identity is case-insensitive; aliases must not evade an explicit DENY.
const scopeIdentity = (value: string) => {
  const unwrapped = value.startsWith('{') && value.endsWith('}') ? value.slice(1, -1) : value;
  const hexadecimal = unwrapped.replaceAll('-', '');
  return /^[0-9a-f]{32}$/i.test(hexadecimal) ? hexadecimal.toLowerCase() : value;
};

@Injectable()
export class AccessPolicyService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async permissions(
    actor: PolicyIdentity,
    executor: DatabaseExecutor = this.db,
  ): Promise<string[]> {
    const result = await sql<{ code: string; has_allow: boolean; has_deny: boolean }>`
      SELECT p.code,
             bool_or(rp.effect='ALLOW') AS has_allow,
             bool_or(rp.effect='DENY') AS has_deny
      FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id AND r.active=true AND r.deleted_at IS NULL
      JOIN role_permissions rp ON rp.role_id=r.id AND rp.company_id=r.company_id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.company_id=${actor.companyId} AND ur.user_id=${actor.userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
      GROUP BY p.code
      ORDER BY p.code
    `.execute(executor);
    return result.rows.filter((row) => row.has_allow && !row.has_deny).map((row) => row.code);
  }

  async hasPermission(
    actor: PolicyIdentity,
    permission: string,
    executor: DatabaseExecutor = this.db,
  ): Promise<boolean> {
    return (await this.permissions(actor, executor)).includes(permission);
  }

  async roles(
    actor: PolicyIdentity,
    executor: DatabaseExecutor = this.db,
  ): Promise<Record<string, JsonValue>[]> {
    const result = await sql<{
      id: string;
      code: string;
      name: string;
      system_role: boolean;
      effective_from: Date;
      effective_to: Date | null;
    }>`
      SELECT r.id, r.code, r.name, r.system_role, ur.effective_from, ur.effective_to
      FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
      WHERE ur.company_id=${actor.companyId} AND ur.user_id=${actor.userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
        AND r.active=true AND r.deleted_at IS NULL
      ORDER BY r.code
    `.execute(executor);
    return result.rows.map((row) => ({
      ...row,
      effective_from: row.effective_from.toISOString(),
      effective_to: row.effective_to?.toISOString() ?? null,
    }));
  }

  async scopes(
    actor: PolicyIdentity,
    executor: DatabaseExecutor = this.db,
  ): Promise<EffectiveScope[]> {
    const result = await sql<EffectiveScope>`
      SELECT 'USER'::text AS source, us.user_id AS source_id, us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      WHERE us.company_id=${actor.companyId} AND us.user_id=${actor.userId}
      UNION ALL
      SELECT 'ROLE'::text AS source, us.role_id AS source_id, us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      JOIN user_roles ur ON ur.company_id=us.company_id AND ur.role_id=us.role_id
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id AND r.active=true AND r.deleted_at IS NULL
      WHERE us.company_id=${actor.companyId} AND ur.user_id=${actor.userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
      ORDER BY scope_type, scope_id, effect DESC
    `.execute(executor);
    return result.rows;
  }

  isContextAllowed(
    scopes: EffectiveScope[],
    companyId: string,
    branchId?: string | null,
    warehouseId?: string | null,
    counterId?: string | null,
  ): boolean {
    const path = [
      { type: 'COMPANY', id: companyId },
      ...(branchId ? [{ type: 'BRANCH', id: branchId }] : []),
      ...(warehouseId ? [{ type: 'WAREHOUSE', id: warehouseId }] : []),
      ...(counterId ? [{ type: 'COUNTER', id: counterId }] : []),
    ];
    const matching = scopes.filter((scope) =>
      path.some(
        (entry) =>
          entry.type === scope.scope_type &&
          scopeIdentity(entry.id) === scopeIdentity(scope.scope_id),
      ),
    );
    if (matching.some((scope) => scope.effect === 'DENY')) return false;
    return matching.some((scope) => scope.effect === 'ALLOW');
  }

  async hasCompanyScope(
    actor: ActorContext,
    executor: DatabaseExecutor = this.db,
  ): Promise<boolean> {
    return this.isContextAllowed(await this.scopes(actor, executor), actor.companyId);
  }

  /**
   * Company scope, or — for an actor limited to part of the company — the branch/warehouse/counter
   * context selected in the current session is allowed (DENY wins). Without a selected branch a
   * branch-scoped actor is outside every branch-scoped endpoint.
   */
  async hasSelectedContextScope(
    actor: ActorContext,
    executor: DatabaseExecutor = this.db,
  ): Promise<boolean> {
    const scopes = await this.scopes(actor, executor);
    if (this.isContextAllowed(scopes, actor.companyId)) return true;
    return this.isSelectedContextAllowed(
      scopes,
      actor.companyId,
      (
        await sql<{
          selected_branch_id: string | null;
          selected_warehouse_id: string | null;
          selected_counter_id: string | null;
        }>`SELECT selected_branch_id,selected_warehouse_id,selected_counter_id FROM user_sessions
        WHERE company_id=${actor.companyId} AND id=${actor.sessionId} AND user_id=${actor.userId}
          AND status='ACTIVE'`.execute(executor)
      ).rows[0],
    );
  }

  /** Pure part of `hasSelectedContextScope`: a session without a selected branch is never enough. */
  isSelectedContextAllowed(
    scopes: EffectiveScope[],
    companyId: string,
    selected:
      | {
          selected_branch_id: string | null;
          selected_warehouse_id: string | null;
          selected_counter_id: string | null;
        }
      | undefined,
  ): boolean {
    if (this.isContextAllowed(scopes, companyId)) return true;
    if (!selected?.selected_branch_id) return false;
    return this.isContextAllowed(
      scopes,
      companyId,
      selected.selected_branch_id,
      selected.selected_warehouse_id,
      selected.selected_counter_id,
    );
  }

  async profile(actor: ActorContext): Promise<Record<string, JsonValue>> {
    const result = await sql<{
      user_id: string;
      username: string;
      email: string | null;
      account_status: string;
      mfa_enabled: boolean;
      user_version_no: number;
      employee_id: string | null;
      employee_no: string | null;
      full_name: string | null;
      job_title: string | null;
      session_id: string;
      client_type: string;
      client_name: string | null;
      mfa_level: string;
      auth_time: Date;
      idle_expires_at: Date;
      absolute_expires_at: Date;
      session_version_no: number;
      selected_branch_id: string | null;
      selected_warehouse_id: string | null;
      selected_counter_id: string | null;
    }>`
      SELECT u.id AS user_id, u.username, u.email, u.account_status, u.mfa_enabled,
             u.version_no AS user_version_no, e.id AS employee_id, e.employee_no, e.full_name, e.job_title,
             s.id AS session_id, s.client_type, s.client_name, s.mfa_level, s.auth_time,
             s.idle_expires_at, s.absolute_expires_at, s.version_no AS session_version_no,
             s.selected_branch_id, s.selected_warehouse_id, s.selected_counter_id
      FROM users u
      JOIN user_sessions s ON s.user_id=u.id AND s.company_id=u.company_id
      LEFT JOIN employees e ON e.id=u.employee_id AND e.company_id=u.company_id
      WHERE u.id=${actor.userId} AND u.company_id=${actor.companyId} AND s.id=${actor.sessionId}
    `.execute(this.db);
    const row = result.rows[0];
    if (!row) return {};
    const [roles, permissions, scopes] = await Promise.all([
      this.roles(actor),
      this.permissions(actor),
      this.scopes(actor),
    ]);
    return {
      user: {
        id: row.user_id,
        username: row.username,
        email: row.email,
        account_status: row.account_status,
        mfa_enabled: row.mfa_enabled,
        version_no: row.user_version_no,
      },
      employee: row.employee_id
        ? {
            id: row.employee_id,
            employee_no: row.employee_no,
            full_name: row.full_name,
            job_title: row.job_title,
          }
        : null,
      roles,
      permissions,
      effective_scopes: scopes.map((scope) => ({ ...scope })),
      session: {
        id: row.session_id,
        client_type: row.client_type,
        client_name: row.client_name,
        mfa_level: row.mfa_level,
        auth_time: row.auth_time.toISOString(),
        idle_expires_at: row.idle_expires_at.toISOString(),
        absolute_expires_at: row.absolute_expires_at.toISOString(),
        version_no: row.session_version_no,
        context: {
          company_id: actor.companyId,
          branch_id: row.selected_branch_id,
          warehouse_id: row.selected_warehouse_id,
          counter_id: row.selected_counter_id,
        },
      },
    };
  }
}
