import type { ApprovalScopeType, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';
import type { ApprovalSubjectScope } from './approval-subject-adapter.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ApprovalScopePath {
  scopeType: ApprovalScopeType;
  scopeId: string;
  branchId: string | null;
  warehouseId: string | null;
  counterId: string | null;
}

export async function canonicalApprovalSubjectScope(
  transaction: Transaction<DatabaseSchema>,
  companyId: string,
  scope: ApprovalSubjectScope,
): Promise<ApprovalScopePath> {
  if (!uuidPattern.test(scope.scopeId)) {
    throw new AppError(409, 'STATE_CONFLICT', 'Approval subject returned an invalid scope');
  }
  if (scope.scopeType === 'COMPANY') {
    if (scope.scopeId !== companyId) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval company scope is invalid');
    }
    return {
      scopeType: 'COMPANY',
      scopeId: companyId,
      branchId: null,
      warehouseId: null,
      counterId: null,
    };
  }

  if (scope.scopeType === 'BRANCH') {
    const branch = await sql<{ id: string }>`
      SELECT id FROM branches WHERE company_id=${companyId} AND id=${scope.scopeId}
    `.execute(transaction);
    if (!branch.rows[0]) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval branch scope is invalid');
    }
    return {
      scopeType: 'BRANCH',
      scopeId: scope.scopeId,
      branchId: scope.scopeId,
      warehouseId: null,
      counterId: null,
    };
  }

  if (scope.scopeType === 'WAREHOUSE') {
    const warehouse = await sql<{ branch_id: string }>`
      SELECT branch_id FROM warehouses WHERE company_id=${companyId} AND id=${scope.scopeId}
    `.execute(transaction);
    const branchId = warehouse.rows[0]?.branch_id;
    if (!branchId || (scope.branchId && scope.branchId !== branchId)) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval warehouse scope is invalid');
    }
    return {
      scopeType: 'WAREHOUSE',
      scopeId: scope.scopeId,
      branchId,
      warehouseId: scope.scopeId,
      counterId: null,
    };
  }

  const counter = await sql<{ branch_id: string }>`
    SELECT branch_id FROM counters WHERE company_id=${companyId} AND id=${scope.scopeId}
  `.execute(transaction);
  const branchId = counter.rows[0]?.branch_id;
  if (!branchId || (scope.branchId && scope.branchId !== branchId)) {
    throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval counter scope is invalid');
  }
  let warehouseId: string | null = null;
  if (scope.warehouseId) {
    const warehouse = await sql<{ id: string }>`
      SELECT id FROM warehouses
      WHERE company_id=${companyId} AND branch_id=${branchId} AND id=${scope.warehouseId}
    `.execute(transaction);
    if (!warehouse.rows[0]) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval counter warehouse is invalid');
    }
    warehouseId = scope.warehouseId;
  }
  return {
    scopeType: 'COUNTER',
    scopeId: scope.scopeId,
    branchId,
    warehouseId,
    counterId: scope.scopeId,
  };
}
