import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';

export async function lockSystemAdministratorContinuity(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
): Promise<void> {
  await sql`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`system-admin-continuity:${companyId}`}, 0)
    )
  `.execute(trx);
}

export async function assertSystemAdministratorRoleRemovalAllowed(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  const result = await usableSystemAdministrators(trx, companyId, { userId, roleId });
  if ((result.rows[0]?.usable_admins ?? 0) < 1) {
    continuityConflict();
  }
}

export async function assertUsableSystemAdministratorRemains(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
): Promise<void> {
  const result = await usableSystemAdministrators(trx, companyId);

  if ((result.rows[0]?.usable_admins ?? 0) < 1) {
    continuityConflict();
  }
}

function usableSystemAdministrators(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
  excludedRoleAssignment?: { userId: string; roleId: string },
) {
  return sql<{ usable_admins: number }>`
    SELECT count(DISTINCT ur.user_id)::int AS usable_admins
    FROM user_roles ur
    JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
    JOIN users u ON u.id=ur.user_id AND u.company_id=ur.company_id
    WHERE ur.company_id=${companyId}
      AND r.code='SYSTEM_ADMIN' AND r.system_role=true
      AND r.active=true AND r.deleted_at IS NULL
      AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND ur.effective_from<=statement_timestamp()
      AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
      AND NOT (
        ${excludedRoleAssignment?.userId ?? null}::uuid IS NOT NULL
        AND ur.user_id=${excludedRoleAssignment?.userId ?? null}::uuid
        AND ur.role_id=${excludedRoleAssignment?.roleId ?? null}::uuid
      )
      AND EXISTS (
        SELECT 1
        FROM user_scopes allow_scope
        WHERE allow_scope.company_id=${companyId}
          AND allow_scope.scope_type='COMPANY'
          AND allow_scope.scope_id=${companyId}
          AND allow_scope.effect='ALLOW'
          AND (
            allow_scope.user_id=ur.user_id
            OR allow_scope.role_id IN (
              SELECT active_role.role_id
              FROM user_roles active_role
              JOIN roles active_role_row
                ON active_role_row.id=active_role.role_id
                AND active_role_row.company_id=active_role.company_id
              WHERE active_role.company_id=${companyId}
                AND active_role.user_id=ur.user_id
                AND active_role_row.active=true AND active_role_row.deleted_at IS NULL
                AND active_role.effective_from<=statement_timestamp()
                AND (active_role.effective_to IS NULL OR active_role.effective_to>statement_timestamp())
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM user_scopes deny_scope
        WHERE deny_scope.company_id=${companyId}
          AND deny_scope.scope_type='COMPANY'
          AND deny_scope.scope_id=${companyId}
          AND deny_scope.effect='DENY'
          AND (
            deny_scope.user_id=ur.user_id
            OR deny_scope.role_id IN (
              SELECT active_role.role_id
              FROM user_roles active_role
              JOIN roles active_role_row
                ON active_role_row.id=active_role.role_id
                AND active_role_row.company_id=active_role.company_id
              WHERE active_role.company_id=${companyId}
                AND active_role.user_id=ur.user_id
                AND active_role_row.active=true AND active_role_row.deleted_at IS NULL
                AND active_role.effective_from<=statement_timestamp()
                AND (active_role.effective_to IS NULL OR active_role.effective_to>statement_timestamp())
            )
          )
      )
  `.execute(trx);
}

function continuityConflict(): never {
  throw new AppError(
    409,
    'STATE_CONFLICT',
    'At least one active SYSTEM_ADMIN with effective company scope must remain',
  );
}
