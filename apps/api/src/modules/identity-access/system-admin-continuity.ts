import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';

export async function lockSystemAdministratorContinuity(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
): Promise<void> {
  const company = await sql<{ id: string }>`
    SELECT id
    FROM companies
    WHERE id=${companyId}
    FOR UPDATE
  `.execute(trx);
  if (!company.rows[0]) {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource not found');
  }
}

export async function assertUsableSystemAdministratorRemains(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
): Promise<void> {
  const result = await sql<{ usable_admins: number }>`
    SELECT count(DISTINCT ur.user_id)::int AS usable_admins
    FROM user_roles ur
    JOIN roles r ON r.id=ur.role_id AND r.company_id=ur.company_id
    JOIN users u ON u.id=ur.user_id AND u.company_id=ur.company_id
    WHERE ur.company_id=${companyId}
      AND r.code='SYSTEM_ADMIN' AND r.system_role=true
      AND r.active=true AND r.deleted_at IS NULL
      AND u.active=true AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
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
                AND active_role.effective_from<=now()
                AND (active_role.effective_to IS NULL OR active_role.effective_to>now())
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
                AND active_role.effective_from<=now()
                AND (active_role.effective_to IS NULL OR active_role.effective_to>now())
            )
          )
      )
  `.execute(trx);

  if ((result.rows[0]?.usable_admins ?? 0) < 1) {
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'At least one active SYSTEM_ADMIN with effective company scope must remain',
    );
  }
}
