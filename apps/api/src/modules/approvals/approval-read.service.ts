import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalRequestStatus,
  ApprovalScopeType,
  Database,
  DatabaseSchema,
  JsonValue,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from './approval-subject-adapter.js';
import {
  ApprovalSubjectAdapterRegistry,
  OWNER_DIRECT_PERMISSION,
} from './approval-subject-adapter.js';
import { canonicalApprovalSubjectScope, type ApprovalScopePath } from './approval-scope.js';

const openStatuses = new Set<ApprovalRequestStatus>(['PENDING', 'IN_REVIEW']);
const statusValues = new Set<ApprovalRequestStatus>([
  'PENDING',
  'IN_REVIEW',
  'APPROVED',
  'REJECTED',
  'RETURNED',
  'CANCELLED',
  'EXPIRED',
]);

export type ApprovalVisibility = 'ASSIGNED' | 'REQUESTED_BY_ME' | 'ALL_VISIBLE';
export type ApprovalSort = '-requested_at' | 'requested_at';

export interface ApprovalListQuery {
  visibility: ApprovalVisibility;
  statuses: ApprovalRequestStatus[];
  subjectType?: string;
  actionCode?: string;
  requestedBy?: string;
  requestedAtGte?: string;
  requestedAtLte?: string;
  cursor?: string;
  pageSize: number;
  sort: ApprovalSort;
}

interface ApprovalRequestRow {
  id: string;
  company_id: string;
  document_no: string;
  status: ApprovalRequestStatus;
  version_no: number;
  approval_policy_id: string;
  approval_policy_version_no: number;
  policy_snapshot_json: JsonValue;
  subject_type: string;
  subject_id: string;
  subject_version_no: number | null;
  action_code: string;
  scope_type: ApprovalScopeType;
  scope_id: string;
  proposed_payload_json?: JsonValue;
  payload_schema_version: number;
  payload_hash: string;
  requested_by: string;
  requested_at: Date;
  current_step_no: number;
  current_approver_role_id: string | null;
  step_started_at: Date;
  sla_due_at: Date | null;
  expires_at: Date | null;
  decision_at: Date | null;
  supersedes_approval_request_id: string | null;
  correlation_id: string;
  maker_username: string;
  maker_full_name: string | null;
}

interface ApprovalActionRow {
  id: string;
  occurred_at: Date;
  step_no: number;
  actor_id: string;
  actor_username: string;
  actor_full_name: string | null;
  actor_role_id: string;
  actor_role_code: string;
  actor_role_name: string;
  action: string;
  comment: string | null;
  scope_type: ApprovalScopeType;
  scope_id: string;
  request_version_before: number;
  request_version_after: number;
  correlation_id: string;
}

interface CursorValue {
  requested_at: string;
  id: string;
  sort: ApprovalSort;
}

interface RenderedRequest {
  row: ApprovalRequestRow;
  subject: ApprovalSubjectState;
  scope: ApprovalScopePath;
  adapter: ApprovalSubjectAdapter;
  context: ApprovalAdapterContext;
  summary: JsonValue;
}

export interface ApprovalListResult {
  items: Record<string, JsonValue>[];
  nextCursor: string | null;
}

export interface ApprovalDetailResult {
  data: Record<string, JsonValue>;
  versionNo: number;
}

function encodeCursor(row: ApprovalRequestRow, sort: ApprovalSort): string {
  return Buffer.from(
    JSON.stringify({ requested_at: row.requested_at.toISOString(), id: row.id, sort }),
  ).toString('base64url');
}

function decodeCursor(value: string | undefined, sort: ApprovalSort): CursorValue | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    const cursor = parsed as Partial<CursorValue>;
    if (
      typeof cursor.requested_at !== 'string' ||
      Number.isNaN(Date.parse(cursor.requested_at)) ||
      typeof cursor.id !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(cursor.id) ||
      cursor.sort !== sort
    ) {
      throw new Error();
    }
    return cursor as CursorValue;
  } catch {
    throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
  }
}

function effectiveStatus(row: ApprovalRequestRow, now: Date): ApprovalRequestStatus {
  if (openStatuses.has(row.status) && row.expires_at && row.expires_at <= now) return 'EXPIRED';
  return row.status;
}

function objectValue(value: JsonValue, label: string): Record<string, JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

function integerValue(value: JsonValue | undefined, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

function stringValue(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

@Injectable()
export class ApprovalReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
  ) {}

  async list(actor: ActorContext, query: ApprovalListQuery): Promise<ApprovalListResult> {
    return this.db.transaction().execute(async (transaction) => {
      await this.assertReadPermission(actor, transaction);
      const now = await this.databaseTime(transaction);
      const scopes = await this.access.scopes(actor, transaction);
      const roleIds = await this.effectiveRoleIds(actor, transaction);
      const canAct = await this.access.hasPermission(actor, 'approval.action.create', transaction);
      const ownerDirect = await this.access.hasPermission(
        actor,
        OWNER_DIRECT_PERMISSION,
        transaction,
      );
      let scanCursor = decodeCursor(query.cursor, query.sort);
      const visible: Array<{ row: ApprovalRequestRow; item: Record<string, JsonValue> }> = [];
      let exhausted = false;

      while (visible.length <= query.pageSize && !exhausted) {
        const candidates = await this.listCandidates(
          transaction,
          actor,
          query,
          roleIds,
          scanCursor,
        );
        exhausted = candidates.length < 100;
        for (const row of candidates) {
          scanCursor = {
            requested_at: row.requested_at.toISOString(),
            id: row.id,
            sort: query.sort,
          };
          const status = effectiveStatus(row, now);
          if (query.statuses.length > 0 && !query.statuses.includes(status)) continue;
          const rendered = await this.renderAuthorizedRequest(
            transaction,
            actor,
            row,
            scopes,
            false,
          );
          if (!rendered) continue;
          visible.push({
            row,
            item: this.listItem(rendered, actor, roleIds, canAct, ownerDirect, status, now),
          });
          if (visible.length > query.pageSize) break;
        }
        if (candidates.length > 0 && visible.length <= query.pageSize) {
          const last = candidates.at(-1)!;
          scanCursor = {
            requested_at: last.requested_at.toISOString(),
            id: last.id,
            sort: query.sort,
          };
        }
      }

      const hasMore = visible.length > query.pageSize;
      const page = hasMore ? visible.slice(0, query.pageSize) : visible;
      return {
        items: page.map(({ item }) => item),
        nextCursor: hasMore && page.length > 0 ? encodeCursor(page.at(-1)!.row, query.sort) : null,
      };
    });
  }

  async detail(actor: ActorContext, approvalId: string): Promise<ApprovalDetailResult> {
    return this.db.transaction().execute(async (transaction) => {
      await this.assertReadPermission(actor, transaction);
      const now = await this.databaseTime(transaction);
      const result = await sql<ApprovalRequestRow>`
        SELECT request.*,
               maker.username AS maker_username,
               employee.full_name AS maker_full_name
        FROM approval_requests request
        JOIN users maker
          ON maker.company_id=request.company_id AND maker.id=request.requested_by
        LEFT JOIN employees employee
          ON employee.company_id=maker.company_id AND employee.id=maker.employee_id
        WHERE request.company_id=${actor.companyId} AND request.id=${approvalId}
        FOR SHARE OF request
      `.execute(transaction);
      const row = result.rows[0];
      if (!row) throw this.notFound();

      const scopes = await this.access.scopes(actor, transaction);
      const rendered = await this.renderAuthorizedRequest(transaction, actor, row, scopes, true);
      if (!rendered) throw this.notFound();
      const roleIds = await this.effectiveRoleIds(actor, transaction);
      const canAct = await this.access.hasPermission(actor, 'approval.action.create', transaction);
      const ownerDirect = await this.access.hasPermission(
        actor,
        OWNER_DIRECT_PERMISSION,
        transaction,
      );
      const status = effectiveStatus(row, now);
      const actions = await this.actions(transaction, actor.companyId, row.id);
      const safePolicy = this.safePolicySnapshot(row.policy_snapshot_json);
      if (row.proposed_payload_json === undefined) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval proposal is unavailable');
      }
      const proposedChange = await rendered.adapter.renderSafeProposedChange(
        rendered.context,
        row.proposed_payload_json,
      );

      return {
        versionNo: row.version_no,
        data: {
          ...this.listItem(rendered, actor, roleIds, canAct, ownerDirect, status, now),
          approval_policy: safePolicy.policy,
          steps: this.stepProgress(safePolicy.steps, actions, row.current_step_no, status),
          proposed_change: proposedChange,
          current_subject: rendered.summary,
          action_history: actions.map((action) => ({
            id: action.id,
            occurred_at: action.occurred_at.toISOString(),
            step_no: action.step_no,
            actor: {
              id: action.actor_id,
              username: action.actor_username,
              full_name: action.actor_full_name,
            },
            actor_role: {
              id: action.actor_role_id,
              code: action.actor_role_code,
              name: action.actor_role_name,
            },
            action: action.action,
            comment: action.comment,
            scope: { type: action.scope_type, id: action.scope_id },
            request_version_before: action.request_version_before,
            request_version_after: action.request_version_after,
            correlation_id: action.correlation_id,
          })),
        },
      };
    });
  }

  private async assertReadPermission(
    actor: ActorContext,
    transaction: Transaction<DatabaseSchema>,
  ): Promise<void> {
    if (!(await this.access.hasPermission(actor, 'approval.request.read', transaction))) {
      throw new AppError(403, 'FORBIDDEN', 'Approval request read permission is required');
    }
  }

  private async databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    const result = await sql<{ now: Date }>`SELECT transaction_timestamp() AS now`.execute(
      transaction,
    );
    const now = result.rows[0]?.now;
    if (!now) throw new Error('Database time was unavailable');
    return now;
  }

  private async effectiveRoleIds(
    actor: ActorContext,
    transaction: Transaction<DatabaseSchema>,
  ): Promise<Set<string>> {
    const roles = await this.access.roles(actor, transaction);
    return new Set(roles.flatMap((role) => (typeof role.id === 'string' ? [role.id] : [])));
  }

  private async listCandidates(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    query: ApprovalListQuery,
    roleIds: Set<string>,
    cursor: CursorValue | null,
  ): Promise<ApprovalRequestRow[]> {
    if (query.visibility === 'ASSIGNED' && roleIds.size === 0) return [];
    const roleIdValues = [...roleIds];
    const descending = query.sort === '-requested_at';
    const result = await sql<ApprovalRequestRow>`
      SELECT request.id, request.company_id, request.document_no, request.status,
             request.version_no, request.approval_policy_id,
             request.approval_policy_version_no, request.policy_snapshot_json,
             request.subject_type, request.subject_id, request.subject_version_no,
             request.action_code, request.scope_type, request.scope_id,
             request.payload_schema_version, request.payload_hash,
             request.requested_by, request.requested_at, request.current_step_no,
             request.current_approver_role_id, request.step_started_at,
             request.sla_due_at, request.expires_at, request.decision_at,
             request.supersedes_approval_request_id, request.correlation_id,
             maker.username AS maker_username,
             employee.full_name AS maker_full_name
      FROM approval_requests request
      JOIN users maker
        ON maker.company_id=request.company_id AND maker.id=request.requested_by
      LEFT JOIN employees employee
        ON employee.company_id=maker.company_id AND employee.id=maker.employee_id
      WHERE request.company_id=${actor.companyId}
        ${query.visibility === 'REQUESTED_BY_ME' ? sql`AND request.requested_by=${actor.userId}` : sql``}
        ${
          query.visibility === 'ASSIGNED'
            ? sql`AND request.current_approver_role_id IN (${sql.join(roleIdValues)})`
            : sql``
        }
        ${query.subjectType ? sql`AND request.subject_type=${query.subjectType}` : sql``}
        ${query.actionCode ? sql`AND request.action_code=${query.actionCode}` : sql``}
        ${query.requestedBy ? sql`AND request.requested_by=${query.requestedBy}` : sql``}
        ${query.requestedAtGte ? sql`AND request.requested_at>=${query.requestedAtGte}` : sql``}
        ${query.requestedAtLte ? sql`AND request.requested_at<=${query.requestedAtLte}` : sql``}
        ${
          cursor
            ? descending
              ? sql`AND (request.requested_at,request.id) < (${cursor.requested_at},${cursor.id}::uuid)`
              : sql`AND (request.requested_at,request.id) > (${cursor.requested_at},${cursor.id}::uuid)`
            : sql``
        }
      ${descending ? sql`ORDER BY request.requested_at DESC, request.id DESC` : sql`ORDER BY request.requested_at ASC, request.id ASC`}
      LIMIT 100
    `.execute(transaction);
    return result.rows;
  }

  private async renderAuthorizedRequest(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    row: ApprovalRequestRow,
    scopes: Awaited<ReturnType<AccessPolicyService['scopes']>>,
    hideScopeFailure: boolean,
  ): Promise<RenderedRequest | null> {
    let adapter: ApprovalSubjectAdapter;
    try {
      adapter = this.registry.resolve(row.subject_type, row.action_code);
    } catch {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject adapter is unavailable');
    }
    const readSubject = await adapter.readSubject(transaction, {
      actor,
      subjectId: row.subject_id,
      actionCode: row.action_code,
    });
    if (!readSubject) {
      if (hideScopeFailure) throw this.notFound();
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject is unavailable');
    }
    if (readSubject.companyId !== actor.companyId) {
      if (hideScopeFailure) throw this.notFound();
      return null;
    }
    let scope: ApprovalScopePath;
    try {
      scope = await canonicalApprovalSubjectScope(transaction, actor.companyId, readSubject.scope);
    } catch {
      if (hideScopeFailure) throw this.notFound();
      return null;
    }
    if (scope.scopeType !== row.scope_type || scope.scopeId !== row.scope_id) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject scope no longer matches');
    }
    if (
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        scope.branchId,
        scope.warehouseId,
        scope.counterId,
      )
    ) {
      if (hideScopeFailure) throw this.notFound();
      return null;
    }
    const subject: ApprovalSubjectState = { ...readSubject, scope };
    const context: ApprovalAdapterContext = {
      transaction,
      actor,
      actionCode: row.action_code,
      subjectId: row.subject_id,
      subject,
    };
    if (!(await adapter.authorizeSubjectRead(context))) {
      if (hideScopeFailure) throw this.notFound();
      return null;
    }
    return {
      row,
      subject,
      scope,
      adapter,
      context,
      summary: await adapter.safeSubjectSummary(context),
    };
  }

  private listItem(
    rendered: RenderedRequest,
    actor: ActorContext,
    roleIds: Set<string>,
    canAct: boolean,
    ownerDirect: boolean,
    status: ApprovalRequestStatus,
    now: Date,
  ): Record<string, JsonValue> {
    const row = rendered.row;
    const isExpired = status === 'EXPIRED';
    const isOverdue =
      openStatuses.has(status) && !isExpired && row.sla_due_at !== null && row.sla_due_at <= now;
    return {
      id: row.id,
      document_no: row.document_no,
      status: row.status,
      effective_status: status,
      version_no: row.version_no,
      maker: {
        id: row.requested_by,
        username: row.maker_username,
        full_name: row.maker_full_name,
      },
      requested_at: row.requested_at.toISOString(),
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      subject_summary: rendered.summary,
      action_code: row.action_code,
      scope: { type: row.scope_type, id: row.scope_id },
      current_step_no: row.current_step_no,
      current_approver_role_id: row.current_approver_role_id,
      step_started_at: row.step_started_at.toISOString(),
      sla_due_at: row.sla_due_at?.toISOString() ?? null,
      is_overdue: isOverdue,
      expires_at: row.expires_at?.toISOString() ?? null,
      is_expired: isExpired,
      is_actionable: openStatuses.has(status) && !isExpired,
      permitted_actions: this.permittedActions(row, actor, roleIds, canAct, ownerDirect, status),
    };
  }

  private permittedActions(
    row: ApprovalRequestRow,
    actor: ActorContext,
    roleIds: Set<string>,
    canAct: boolean,
    ownerDirect: boolean,
    status: ApprovalRequestStatus,
  ): JsonValue[] {
    if (
      !canAct ||
      !openStatuses.has(status) ||
      !row.current_approver_role_id ||
      !roleIds.has(row.current_approver_role_id)
    ) {
      return [];
    }
    const snapshot = this.safePolicySnapshot(row.policy_snapshot_json);
    const step = snapshot.steps.find((item) => item.step_no === row.current_step_no);
    if (!step) return [];
    // OWNER-DIRECT-01: the Owner may put their own request into effect; other makers may not act.
    if (!step.allow_self_approval && row.requested_by === actor.userId)
      return ownerDirect ? ['APPROVE'] : [];
    return ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'];
  }

  private safePolicySnapshot(value: JsonValue): {
    policy: Record<string, JsonValue>;
    steps: Array<{
      step_no: number;
      approver_role_id: string;
      min_approvals: number;
      allow_self_approval: boolean;
      sla_minutes: number | null;
    }>;
  } {
    const source = objectValue(value, 'Approval policy snapshot');
    if (!Array.isArray(source.steps)) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval policy steps are invalid');
    }
    const steps = source.steps.map((item, index) => {
      const step = objectValue(item, 'Approval policy step');
      const stepNo = integerValue(step.step_no, 'Approval policy step number');
      if (stepNo !== index + 1 || typeof step.allow_self_approval !== 'boolean') {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy step order is invalid');
      }
      const sla = step.sla_minutes;
      if (!(sla === null || (typeof sla === 'number' && Number.isInteger(sla) && sla > 0))) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy step SLA is invalid');
      }
      return {
        step_no: stepNo,
        approver_role_id: stringValue(step.approver_role_id, 'Approval policy approver role'),
        min_approvals: integerValue(step.min_approvals, 'Approval policy approval count'),
        allow_self_approval: step.allow_self_approval,
        sla_minutes: sla,
      };
    });
    const policy: Record<string, JsonValue> = {
      id: stringValue(source.approval_policy_id, 'Approval policy ID'),
      version_no: integerValue(source.approval_policy_version_no, 'Approval policy version'),
      module: stringValue(source.module, 'Approval policy module'),
      action_code: stringValue(source.action_code, 'Approval policy action'),
      scope_type: stringValue(source.scope_type, 'Approval policy scope type'),
      scope_id: source.scope_id ?? null,
      matched_conditions: source.matched_conditions ?? {},
      effective_from: stringValue(source.effective_from, 'Approval policy effective date'),
      effective_to: source.effective_to ?? null,
      expires_after_minutes: source.expires_after_minutes ?? null,
    };
    return { policy, steps };
  }

  private stepProgress(
    steps: ReturnType<ApprovalReadService['safePolicySnapshot']>['steps'],
    actions: ApprovalActionRow[],
    currentStepNo: number,
    status: ApprovalRequestStatus,
  ): JsonValue[] {
    return steps.map((step) => {
      const approvals = actions.filter(
        (action) => action.step_no === step.step_no && action.action === 'APPROVE',
      ).length;
      return {
        ...step,
        approval_count: approvals,
        is_complete: approvals >= step.min_approvals,
        is_current: openStatuses.has(status) && step.step_no === currentStepNo,
      };
    });
  }

  private async actions(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    approvalId: string,
  ): Promise<ApprovalActionRow[]> {
    const result = await sql<ApprovalActionRow>`
      SELECT action.id, action.occurred_at, action.step_no, action.actor_id,
             actor.username AS actor_username, employee.full_name AS actor_full_name,
             action.actor_role_id, role.code AS actor_role_code, role.name AS actor_role_name,
             action.action, action.comment, action.scope_type, action.scope_id,
             action.request_version_before, action.request_version_after, action.correlation_id
      FROM approval_actions action
      JOIN users actor ON actor.company_id=action.company_id AND actor.id=action.actor_id
      LEFT JOIN employees employee
        ON employee.company_id=actor.company_id AND employee.id=actor.employee_id
      JOIN roles role ON role.company_id=action.company_id AND role.id=action.actor_role_id
      WHERE action.company_id=${companyId} AND action.approval_request_id=${approvalId}
      ORDER BY action.occurred_at, action.id
    `.execute(transaction);
    return result.rows;
  }

  private notFound(): AppError {
    return new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');
  }
}

export function isApprovalStatus(value: string): value is ApprovalRequestStatus {
  return statusValues.has(value as ApprovalRequestStatus);
}
