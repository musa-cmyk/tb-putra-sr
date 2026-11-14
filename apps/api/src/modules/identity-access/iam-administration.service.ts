import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { revokeAffectedUserSessions } from '../authentication/session-revocation.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { AccessPolicyService, type EffectiveScope } from './access-policy.service.js';
import {
  assertSystemAdministratorRoleRemovalAllowed,
  assertUsableSystemAdministratorRemains,
  lockSystemAdministratorContinuity,
} from './system-admin-continuity.js';

type ScopeType = 'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER';
type Effect = 'ALLOW' | 'DENY';

@Injectable()
export class IamAdministrationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async permissions(): Promise<Record<string, JsonValue>[]> {
    const result = await sql<{
      id: string;
      code: string;
      module: string;
      action: string;
      description: string;
      sensitive: boolean;
      version_no: number;
    }>`
      SELECT id, code, module, action, description, sensitive, version_no
      FROM permissions ORDER BY module, code
    `.execute(this.db);
    return result.rows;
  }

  async userRoles(companyId: string, userId: string): Promise<Record<string, JsonValue>[]> {
    const result = await sql<{
      role_id: string;
      code: string;
      name: string;
      effective_from: Date;
      effective_to: Date | null;
      active_now: boolean;
    }>`
      SELECT r.id AS role_id, r.code, r.name, ur.effective_from, ur.effective_to,
             (ur.effective_from <= now() AND (ur.effective_to IS NULL OR ur.effective_to > now())
              AND r.active=true AND r.deleted_at IS NULL) AS active_now
      FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
      WHERE ur.company_id=${companyId} AND ur.user_id=${userId}
      ORDER BY ur.effective_from DESC, r.code
    `.execute(this.db);
    return result.rows.map((row) => ({
      ...row,
      effective_from: row.effective_from.toISOString(),
      effective_to: row.effective_to?.toISOString() ?? null,
    }));
  }

  async assignRole(
    actor: ActorContext,
    userId: string,
    idempotencyKey: string,
    input: { role_id: string; effective_from: string; effective_to?: string | null | undefined },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ userId, ...input });
    return this.db.transaction().execute(async (trx) => {
      await lockSystemAdministratorContinuity(trx, actor.companyId);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-03',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await this.assertUserAndRole(trx, actor.companyId, userId, input.role_id);
      await this.assertRoleWithinActorAuthority(trx, actor, input.role_id);
      await sql`
        INSERT INTO user_roles(company_id, user_id, role_id, effective_from, effective_to, created_by)
        VALUES (${actor.companyId}, ${userId}, ${input.role_id}, ${input.effective_from}, ${input.effective_to ?? null}, ${actor.userId})
      `.execute(trx);
      await assertUsableSystemAdministratorRemains(trx, actor.companyId);
      await this.revokeUserSessions(trx, actor, userId, 'ROLE_ASSIGNED');
      const response = {
        user_id: userId,
        role_id: input.role_id,
        effective_from: new Date(input.effective_from).toISOString(),
        effective_to: input.effective_to ? new Date(input.effective_to).toISOString() : null,
      };
      await this.recordMutation(
        trx,
        actor,
        claim.id,
        'iam.user_role.assigned',
        'user',
        userId,
        null,
        response,
      );
      return response;
    });
  }

  async revokeRole(
    actor: ActorContext,
    userId: string,
    roleId: string,
    idempotencyKey: string,
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ userId, roleId });
    return this.db.transaction().execute(async (trx) => {
      await lockSystemAdministratorContinuity(trx, actor.companyId);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-04',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await assertSystemAdministratorRoleRemovalAllowed(trx, actor.companyId, userId, roleId);
      const changed = await sql<{ effective_from: Date; effective_to: Date }>`
        UPDATE user_roles SET effective_to=statement_timestamp()
        WHERE company_id=${actor.companyId} AND user_id=${userId} AND role_id=${roleId}
          AND effective_from<=statement_timestamp()
          AND (effective_to IS NULL OR effective_to>statement_timestamp())
        RETURNING effective_from, effective_to
      `.execute(trx);
      if (!changed.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      await assertUsableSystemAdministratorRemains(trx, actor.companyId);
      await this.revokeUserSessions(trx, actor, userId, 'ROLE_REVOKED');
      const response = {
        user_id: userId,
        role_id: roleId,
        effective_to: changed.rows[0].effective_to.toISOString(),
      };
      await this.recordMutation(
        trx,
        actor,
        claim.id,
        'iam.user_role.revoked',
        'user',
        userId,
        null,
        response,
      );
      return response;
    });
  }

  async userScopes(companyId: string, userId: string): Promise<Record<string, JsonValue>[]> {
    const result = await sql<{
      source: 'USER' | 'ROLE';
      source_id: string;
      role_code: string | null;
      scope_type: ScopeType;
      scope_id: string;
      effect: Effect;
    }>`
      SELECT 'USER'::text AS source, us.user_id AS source_id, NULL::text AS role_code,
             us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      WHERE us.company_id=${companyId} AND us.user_id=${userId}
      UNION ALL
      SELECT 'ROLE'::text AS source, us.role_id AS source_id, r.code AS role_code,
             us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      JOIN roles r ON r.id=us.role_id AND r.company_id=us.company_id
      JOIN user_roles ur ON ur.role_id=r.id AND ur.company_id=r.company_id
      WHERE us.company_id=${companyId} AND ur.user_id=${userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
        AND r.active=true AND r.deleted_at IS NULL
      ORDER BY source, scope_type, scope_id, effect
    `.execute(this.db);
    return result.rows.map((row) => ({
      ...row,
      scope_key:
        row.source === 'USER' ? this.scopeKey(row.scope_type, row.scope_id, row.effect) : null,
    }));
  }

  async assignScope(
    actor: ActorContext,
    userId: string,
    idempotencyKey: string,
    input: { scope_type: ScopeType; scope_id: string; effect: Effect },
  ): Promise<Record<string, JsonValue>> {
    const requestHash = this.idempotency.requestHash({ userId, ...input });
    return this.db.transaction().execute(async (trx) => {
      await lockSystemAdministratorContinuity(trx, actor.companyId);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-06',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      await this.assertUser(trx, actor.companyId, userId);
      await this.assertScopeTarget(trx, actor.companyId, input.scope_type, input.scope_id);
      await this.assertActorCanManageScope(trx, actor, input.scope_type, input.scope_id);
      await sql`
        INSERT INTO user_scopes(company_id, user_id, role_id, scope_type, scope_id, effect, created_by)
        VALUES (${actor.companyId}, ${userId}, NULL, ${input.scope_type}, ${input.scope_id}, ${input.effect}, ${actor.userId})
      `.execute(trx);
      await assertUsableSystemAdministratorRemains(trx, actor.companyId);
      await this.revokeUserSessions(trx, actor, userId, 'SCOPE_ASSIGNED', true);
      const response = {
        user_id: userId,
        ...input,
        scope_key: this.scopeKey(input.scope_type, input.scope_id, input.effect),
      };
      await this.recordMutation(
        trx,
        actor,
        claim.id,
        'iam.user_scope.assigned',
        'user',
        userId,
        null,
        response,
      );
      return response;
    });
  }

  async revokeScope(
    actor: ActorContext,
    userId: string,
    scopeKey: string,
    idempotencyKey: string,
  ): Promise<Record<string, JsonValue>> {
    const decoded = this.parseScopeKey(scopeKey);
    const requestHash = this.idempotency.requestHash({ userId, ...decoded });
    return this.db.transaction().execute(async (trx) => {
      await lockSystemAdministratorContinuity(trx, actor.companyId);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-07',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const removed = await sql<{ scope_type: ScopeType; scope_id: string; effect: Effect }>`
        DELETE FROM user_scopes
        WHERE company_id=${actor.companyId} AND user_id=${userId} AND role_id IS NULL
          AND scope_type=${decoded.scope_type} AND scope_id=${decoded.scope_id} AND effect=${decoded.effect}
        RETURNING scope_type, scope_id, effect
      `.execute(trx);
      if (!removed.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      await assertUsableSystemAdministratorRemains(trx, actor.companyId);
      await this.revokeUserSessions(trx, actor, userId, 'SCOPE_REVOKED');
      const response = { user_id: userId, ...removed.rows[0], revoked: true };
      await this.recordMutation(
        trx,
        actor,
        claim.id,
        'iam.user_scope.revoked',
        'user',
        userId,
        removed.rows[0],
        response,
      );
      return response;
    });
  }

  async replaceRolePermissions(
    actor: ActorContext,
    roleId: string,
    idempotencyKey: string,
    expectedVersion: number,
    assignments: Array<{ permission_id: string; effect: Effect }>,
  ): Promise<Record<string, JsonValue>> {
    const normalized = [...assignments].sort((a, b) =>
      a.permission_id.localeCompare(b.permission_id),
    );
    const requestHash = this.idempotency.requestHash({
      roleId,
      expectedVersion,
      assignments: normalized,
    });
    return this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'IAM-08',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const role = await sql<{ version_no: number; system_role: boolean; code: string }>`
        SELECT version_no, system_role, code FROM roles
        WHERE id=${roleId} AND company_id=${actor.companyId} AND deleted_at IS NULL FOR UPDATE
      `.execute(trx);
      const row = role.rows[0];
      if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
      if (row.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Resource version is stale');
      if (row.system_role && row.code === 'SYSTEM_ADMIN') {
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'SYSTEM_ADMIN authority is protected from generic permission replacement',
        );
      }
      if (new Set(normalized.map((item) => item.permission_id)).size !== normalized.length) {
        throw AppError.validation(
          'permissions',
          'DUPLICATE_PERMISSION',
          'Permission assignments must be unique',
        );
      }
      if (normalized.length) {
        const ids = normalized.map((item) => item.permission_id);
        const existing = await sql<{
          id: string;
        }>`SELECT id FROM permissions WHERE id = ANY(${ids}::uuid[])`.execute(trx);
        if (existing.rows.length !== ids.length)
          throw AppError.validation('permissions', 'UNKNOWN_PERMISSION', 'Unknown permission');
      }
      await this.assertPermissionsWithinActorAuthority(trx, actor, normalized);
      const before = await sql<{ permission_id: string; effect: Effect }>`
        SELECT permission_id, effect FROM role_permissions
        WHERE company_id=${actor.companyId} AND role_id=${roleId} ORDER BY permission_id
      `.execute(trx);
      await sql`DELETE FROM role_permissions WHERE company_id=${actor.companyId} AND role_id=${roleId}`.execute(
        trx,
      );
      for (const assignment of normalized) {
        await sql`
          INSERT INTO role_permissions(company_id, role_id, permission_id, effect, created_by)
          VALUES (${actor.companyId}, ${roleId}, ${assignment.permission_id}, ${assignment.effect}, ${actor.userId})
        `.execute(trx);
      }
      await sql`
        UPDATE roles SET version_no=version_no+1, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${roleId} AND company_id=${actor.companyId}
      `.execute(trx);
      await this.revokeRoleSessions(trx, actor, roleId, 'ROLE_PERMISSIONS_CHANGED');
      const response = { role_id: roleId, permissions: normalized, version_no: row.version_no + 1 };
      await this.recordMutation(
        trx,
        actor,
        claim.id,
        'iam.role_permissions.replaced',
        'role',
        roleId,
        before.rows,
        response,
      );
      return response;
    });
  }

  private scopeKey(scopeType: ScopeType, scopeId: string, effect: Effect): string {
    return Buffer.from(`${scopeType}:${scopeId}:${effect}`).toString('base64url');
  }

  private parseScopeKey(value: string): {
    scope_type: ScopeType;
    scope_id: string;
    effect: Effect;
  } {
    let decoded = '';
    try {
      decoded = Buffer.from(value, 'base64url').toString('utf8');
    } catch {
      /* rejected below */
    }
    const match = /^(COMPANY|BRANCH|WAREHOUSE|COUNTER):([0-9a-f-]{36}):(ALLOW|DENY)$/i.exec(
      decoded,
    );
    if (!match) throw AppError.validation('scopeKey', 'INVALID_SCOPE_KEY', 'Scope key is invalid');
    return {
      scope_type: match[1]!.toUpperCase() as ScopeType,
      scope_id: match[2]!,
      effect: match[3]!.toUpperCase() as Effect,
    };
  }

  private async assertUser(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    userId: string,
  ): Promise<void> {
    const result = await sql<{
      id: string;
    }>`SELECT id FROM users WHERE id=${userId} AND company_id=${companyId} AND deleted_at IS NULL`.execute(
      trx,
    );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }

  private async assertUserAndRole(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    userId: string,
    roleId: string,
  ): Promise<void> {
    const result = await sql<{ valid: boolean }>`
      SELECT EXISTS(SELECT 1 FROM users WHERE id=${userId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL)
         AND EXISTS(SELECT 1 FROM roles WHERE id=${roleId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL) AS valid
    `.execute(trx);
    if (!result.rows[0]?.valid) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }

  private async assertScopeTarget(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    type: ScopeType,
    id: string,
  ): Promise<void> {
    const table =
      type === 'COMPANY'
        ? 'companies'
        : type === 'BRANCH'
          ? 'branches'
          : type === 'WAREHOUSE'
            ? 'warehouses'
            : 'counters';
    const result =
      type === 'COMPANY'
        ? await sql<{
            valid: boolean;
          }>`SELECT EXISTS(SELECT 1 FROM companies WHERE id=${id} AND id=${companyId} AND active=true) AS valid`.execute(
            trx,
          )
        : // Lock the active polymorphic target until assignment commits/rolls back.
          // Organization deactivation takes FOR UPDATE on this same master row;
          // a prior EXISTS snapshot alone cannot serialize the new reference.
          await sql<{
            valid: boolean;
          }>`SELECT true AS valid FROM ${sql.table(table)} WHERE id=${id} AND company_id=${companyId} AND active=true AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
    if (!result.rows[0]?.valid) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }

  private async assertRoleWithinActorAuthority(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    roleId: string,
  ): Promise<void> {
    const permissions = await sql<{ permission_id: string; effect: Effect }>`
      SELECT permission_id, effect FROM role_permissions
      WHERE company_id=${actor.companyId} AND role_id=${roleId}
    `.execute(trx);
    await this.assertPermissionsWithinActorAuthority(trx, actor, permissions.rows);

    const roleScopes = await sql<EffectiveScope>`
      SELECT 'ROLE'::text AS source, role_id AS source_id, scope_type, scope_id, effect
      FROM user_scopes
      WHERE company_id=${actor.companyId} AND role_id=${roleId} AND effect='ALLOW'
    `.execute(trx);
    for (const scope of roleScopes.rows) {
      await this.assertActorCanManageScope(trx, actor, scope.scope_type, scope.scope_id);
    }
  }

  private async revokeUserSessions(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    userId: string,
    reason: string,
    failFastSessionLock = false,
  ): Promise<void> {
    if (
      failFastSessionLock &&
      (!('sessionLockProtocol' in revokeAffectedUserSessions) ||
        revokeAffectedUserSessions.sessionLockProtocol !== 1)
    )
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Scope assignment session locking is unavailable',
        false,
      );
    try {
      await revokeAffectedUserSessions(trx, this.audit, this.outbox, {
        actor,
        userId,
        reason,
        ...(failFastSessionLock ? { sessionLock: 'NOWAIT' as const } : {}),
      });
    } catch (error) {
      // Deactivation can already hold the affected session while waiting for our
      // organization row. Abort this whole assignment instead of creating a lock cycle.
      if (
        failFastSessionLock &&
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === '55P03'
      )
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Scope assignment conflicts with an active session operation',
          false,
        );
      throw error;
    }
  }

  private async revokeRoleSessions(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    roleId: string,
    reason: string,
  ): Promise<void> {
    const users = await sql<{ user_id: string }>`
      SELECT DISTINCT user_id FROM user_roles
      WHERE company_id=${actor.companyId} AND role_id=${roleId}
        AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now())
    `.execute(trx);
    for (const user of users.rows) {
      await this.revokeUserSessions(trx, actor, user.user_id, reason);
    }
  }

  private async assertPermissionsWithinActorAuthority(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    assignments: Array<{ permission_id: string; effect: Effect }>,
  ): Promise<void> {
    const allowedIds = assignments
      .filter((assignment) => assignment.effect === 'ALLOW')
      .map((assignment) => assignment.permission_id);
    if (!allowedIds.length) return;
    const actorPermissions = await sql<{ id: string; has_allow: boolean; has_deny: boolean }>`
      SELECT p.id, bool_or(rp.effect='ALLOW') AS has_allow, bool_or(rp.effect='DENY') AS has_deny
      FROM user_roles ur
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
        AND r.active=true AND r.deleted_at IS NULL
      JOIN role_permissions rp ON rp.role_id=r.id AND rp.company_id=r.company_id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.company_id=${actor.companyId} AND ur.user_id=${actor.userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
        AND p.id=ANY(${allowedIds}::uuid[])
      GROUP BY p.id
    `.execute(trx);
    const effective = new Set(
      actorPermissions.rows
        .filter((permission) => permission.has_allow && !permission.has_deny)
        .map((permission) => permission.id),
    );
    if (allowedIds.some((permissionId) => !effective.has(permissionId))) {
      throw new AppError(403, 'FORBIDDEN', 'Cannot grant permissions outside the actor authority');
    }
  }

  private async assertActorCanManageScope(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    scopeType: ScopeType,
    scopeId: string,
  ): Promise<void> {
    const actorScopes = await sql<EffectiveScope>`
      SELECT 'USER'::text AS source, us.user_id AS source_id,
             us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      WHERE us.company_id=${actor.companyId} AND us.user_id=${actor.userId}
      UNION ALL
      SELECT 'ROLE'::text AS source, us.role_id AS source_id,
             us.scope_type, us.scope_id, us.effect
      FROM user_scopes us
      JOIN user_roles ur ON ur.company_id=us.company_id AND ur.role_id=us.role_id
      JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
        AND r.active=true AND r.deleted_at IS NULL
      WHERE us.company_id=${actor.companyId} AND ur.user_id=${actor.userId}
        AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
    `.execute(trx);
    let branchId: string | null = null;
    let warehouseId: string | null = null;
    let counterId: string | null = null;
    if (scopeType === 'BRANCH') branchId = scopeId;
    if (scopeType === 'WAREHOUSE') {
      const target = await sql<{ branch_id: string }>`
        SELECT branch_id FROM warehouses
        WHERE id=${scopeId} AND company_id=${actor.companyId} AND active=true AND deleted_at IS NULL
      `.execute(trx);
      branchId = target.rows[0]?.branch_id ?? null;
      warehouseId = scopeId;
    }
    if (scopeType === 'COUNTER') {
      const target = await sql<{ branch_id: string; default_warehouse_id: string }>`
        SELECT branch_id, default_warehouse_id FROM counters
        WHERE id=${scopeId} AND company_id=${actor.companyId} AND active=true AND deleted_at IS NULL
      `.execute(trx);
      branchId = target.rows[0]?.branch_id ?? null;
      warehouseId = target.rows[0]?.default_warehouse_id ?? null;
      counterId = scopeId;
    }
    if (
      !this.access.isContextAllowed(
        actorScopes.rows,
        actor.companyId,
        branchId,
        warehouseId,
        counterId,
      )
    ) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Resource is outside the effective scope');
    }
    await this.assertNoDeniedDescendant(trx, actor.companyId, actorScopes.rows, scopeType, scopeId);
  }

  private async assertNoDeniedDescendant(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    actorScopes: EffectiveScope[],
    scopeType: ScopeType,
    scopeId: string,
  ): Promise<void> {
    const denied = actorScopes.filter((scope) => scope.effect === 'DENY');
    if (!denied.length || scopeType === 'COUNTER') return;
    if (scopeType === 'COMPANY') {
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Cannot delegate a scope containing an effective DENY',
      );
    }
    const deniedWarehouses = denied
      .filter((scope) => scope.scope_type === 'WAREHOUSE')
      .map((scope) => scope.scope_id);
    const deniedCounters = denied
      .filter((scope) => scope.scope_type === 'COUNTER')
      .map((scope) => scope.scope_id);
    if (scopeType === 'BRANCH') {
      const nested = await sql<{ denied: boolean }>`
        SELECT (
          EXISTS(
            SELECT 1 FROM warehouses
            WHERE company_id=${companyId} AND branch_id=${scopeId}
              AND id=ANY(${deniedWarehouses}::uuid[])
          ) OR EXISTS(
            SELECT 1 FROM counters
            WHERE company_id=${companyId} AND branch_id=${scopeId}
              AND id=ANY(${deniedCounters}::uuid[])
          )
        ) AS denied
      `.execute(trx);
      if (nested.rows[0]?.denied) {
        throw new AppError(
          403,
          'SCOPE_FORBIDDEN',
          'Cannot delegate a scope containing an effective DENY',
        );
      }
    }
    if (scopeType === 'WAREHOUSE') {
      if (
        deniedWarehouses.includes(scopeId) ||
        (deniedCounters.length > 0 &&
          (
            await sql<{ denied: boolean }>`
              SELECT EXISTS(
                SELECT 1 FROM counters
                WHERE company_id=${companyId} AND default_warehouse_id=${scopeId}
                  AND id=ANY(${deniedCounters}::uuid[])
              ) AS denied
            `.execute(trx)
          ).rows[0]?.denied)
      ) {
        throw new AppError(
          403,
          'SCOPE_FORBIDDEN',
          'Cannot delegate a scope containing an effective DENY',
        );
      }
    }
  }

  private async recordMutation(
    trx: Transaction<DatabaseSchema>,
    actor: ActorContext,
    claimId: string,
    action: string,
    entityType: string,
    entityId: string,
    before: unknown,
    response: Record<string, JsonValue>,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType,
      entityId,
      requestId: actor.requestId,
      before,
      after: response,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: entityType,
      aggregateId: entityId,
      eventType: action,
      requestId: actor.requestId,
      payload: response,
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: response,
      resourceType: entityType,
      resourceId: entityId,
    });
  }
}
