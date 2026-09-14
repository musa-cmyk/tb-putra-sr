import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalScopeType,
  Database,
  DatabaseSchema,
  JsonValue,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectAdapter,
  ApprovalSubjectScope,
  ApprovalSubjectState,
} from './approval-subject-adapter.js';
import { ApprovalSubjectAdapterRegistry } from './approval-subject-adapter.js';

const IDEMPOTENCY_SCOPE = 'F0B.APPROVAL_REQUEST.CREATE';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface ApprovalPolicyRow {
  id: string;
  company_id: string;
  module: string;
  action_code: string;
  scope_type: ApprovalScopeType;
  scope_id: string | null;
  condition_json: JsonValue;
  expires_after_minutes: number | null;
  effective_from: Date;
  effective_to: Date | null;
  version_no: number;
}

interface ApprovalPolicyStepRow {
  id: string;
  step_no: number;
  approver_role_id: string | null;
  min_approvals: number;
  allow_self_approval: boolean;
  sla_minutes: number | null;
}

export interface CreateApprovalRequestCommand {
  subjectType: string;
  subjectId: string;
  actionCode: string;
  proposedPayload: unknown;
  payloadSchemaVersion: number;
  expectedSubjectVersion?: number | null;
  supersedesApprovalRequestId?: string | null;
}

export interface ApprovalRequestCreated {
  id: string;
  document_no: string;
  status: 'PENDING';
  version_no: number;
  approval_policy_id: string;
  approval_policy_version_no: number;
  subject_type: string;
  subject_id: string;
  subject_version_no: number | null;
  action_code: string;
  scope_type: ApprovalScopeType;
  scope_id: string;
  payload_schema_version: number;
  payload_hash: string;
  requested_by: string;
  requested_at: string;
  current_step_no: number;
  current_approver_role_id: string;
  step_started_at: string;
  sla_due_at: string | null;
  expires_at: string | null;
  supersedes_approval_request_id: string | null;
  correlation_id: string;
}

function addMinutes(value: Date, minutes: number | null): Date | null {
  return minutes === null ? null : new Date(value.getTime() + minutes * 60_000);
}

function asIso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function isObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function replayResponse(value: JsonValue | undefined): ApprovalRequestCreated {
  if (
    !value ||
    !isObject(value) ||
    typeof value.id !== 'string' ||
    typeof value.document_no !== 'string' ||
    value.status !== 'PENDING' ||
    typeof value.version_no !== 'number' ||
    typeof value.approval_policy_id !== 'string' ||
    typeof value.approval_policy_version_no !== 'number' ||
    typeof value.subject_type !== 'string' ||
    typeof value.subject_id !== 'string' ||
    !(typeof value.subject_version_no === 'number' || value.subject_version_no === null) ||
    typeof value.action_code !== 'string' ||
    typeof value.scope_type !== 'string' ||
    !['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'].includes(value.scope_type) ||
    typeof value.scope_id !== 'string' ||
    typeof value.payload_schema_version !== 'number' ||
    typeof value.payload_hash !== 'string' ||
    typeof value.requested_by !== 'string' ||
    typeof value.requested_at !== 'string' ||
    typeof value.current_step_no !== 'number' ||
    typeof value.current_approver_role_id !== 'string' ||
    typeof value.step_started_at !== 'string' ||
    !(typeof value.sla_due_at === 'string' || value.sla_due_at === null) ||
    !(typeof value.expires_at === 'string' || value.expires_at === null) ||
    !(
      typeof value.supersedes_approval_request_id === 'string' ||
      value.supersedes_approval_request_id === null
    ) ||
    typeof value.correlation_id !== 'string'
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Stored idempotency response is invalid');
  }
  return value as unknown as ApprovalRequestCreated;
}

function pgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

@Injectable()
export class ApprovalRequestService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async create(
    actor: ActorContext,
    idempotencyKey: string,
    command: CreateApprovalRequestCommand,
  ): Promise<ApprovalRequestCreated> {
    const adapter = this.registry.resolve(command.subjectType, command.actionCode);
    this.validateCommand(actor, adapter, command);

    return this.db.transaction().execute(async (transaction) => {
      const requestedAt = await this.databaseTime(transaction);
      await this.authorizeIdentityAndPermission(
        transaction,
        actor,
        adapter.makerPermission(command.actionCode),
      );
      const readSubject = await adapter.readSubject(transaction, {
        actor,
        subjectId: command.subjectId,
        actionCode: command.actionCode,
      });
      if (!readSubject) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval subject was not found');
      }
      if (readSubject.companyId !== actor.companyId) {
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval subject is outside the active company');
      }
      const subject: ApprovalSubjectState = {
        ...readSubject,
        scope: await this.canonicalSubjectScope(
          transaction,
          actor.companyId,
          readSubject.scope,
        ),
      };

      const context: ApprovalAdapterContext = {
        transaction,
        actor,
        actionCode: command.actionCode,
        subjectId: command.subjectId,
        subject,
      };

      await this.authorizeSubject(actor, adapter, context);
      this.validateSubjectVersion(adapter, subject, command.expectedSubjectVersion);

      const policyCandidates = await this.readEffectivePolicyCandidates(
        transaction,
        actor.companyId,
        adapter.module,
        command.actionCode,
        subject.scope,
        requestedAt,
      );

      const canonicalPayload = await adapter.canonicalizeProposal(
        context,
        command.proposedPayload,
      );
      await adapter.validateProposal(context, canonicalPayload, command.payloadSchemaVersion);

      const payloadHash = this.idempotency.requestHash(canonicalPayload);
      const requestHash = this.idempotency.requestHash({
        requested_by: actor.userId,
        subject_type: command.subjectType,
        subject_id: command.subjectId,
        action_code: command.actionCode,
        subject_version_no: subject.versionNo,
        payload_schema_version: command.payloadSchemaVersion,
        proposed_payload: canonicalPayload,
        supersedes_approval_request_id: command.supersedesApprovalRequestId ?? null,
      });
      const claim = await this.idempotency.claim(transaction, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: IDEMPOTENCY_SCOPE,
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return replayResponse(claim.responseJson);

      const policy = await this.resolveApplicablePolicy(
        adapter,
        context,
        canonicalPayload,
        policyCandidates,
      );
      const steps = await this.readAndValidateSteps(transaction, actor.companyId, policy.id);
      const firstStep = steps[0];
      if (!firstStep?.approver_role_id) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy has no valid first step');
      }
      await this.validateSupersedes(transaction, actor.companyId, command);

      const existingOpen = await sql<{ id: string }>`
        SELECT id
        FROM approval_requests
        WHERE company_id = ${actor.companyId}
          AND subject_type = ${command.subjectType}
          AND subject_id = ${command.subjectId}
          AND action_code = ${command.actionCode}
          AND status IN ('PENDING', 'IN_REVIEW')
        LIMIT 1
      `.execute(transaction);
      if (existingOpen.rows[0]) {
        throw new AppError(409, 'STATE_CONFLICT', 'An open approval request already exists');
      }

      const requestId = randomUUID();
      const documentNo = `APR-${randomUUID()}`;
      const slaDueAt = addMinutes(requestedAt, firstStep.sla_minutes);
      const expiresAt = addMinutes(requestedAt, policy.expires_after_minutes);
      const policySnapshot: JsonValue = {
        approval_policy_id: policy.id,
        approval_policy_version_no: policy.version_no,
        module: policy.module,
        action_code: policy.action_code,
        scope_type: policy.scope_type,
        scope_id: policy.scope_id,
        matched_conditions: policy.condition_json,
        effective_from: policy.effective_from.toISOString(),
        effective_to: asIso(policy.effective_to),
        expires_after_minutes: policy.expires_after_minutes,
        steps: steps.map((step) => ({
          step_no: step.step_no,
          approver_role_id: step.approver_role_id,
          min_approvals: step.min_approvals,
          allow_self_approval: step.allow_self_approval,
          sla_minutes: step.sla_minutes,
        })),
      };

      try {
        await sql`
          INSERT INTO approval_requests(
            id, company_id, document_no, status, created_by, updated_by,
            approval_policy_id, approval_policy_version_no, policy_snapshot_json,
            subject_type, subject_id, subject_version_no, action_code, scope_type, scope_id,
            proposed_payload_json, payload_schema_version, payload_hash,
            requested_by, requested_at, current_step_no, current_approver_role_id,
            step_started_at, sla_due_at, expires_at, supersedes_approval_request_id,
            correlation_id
          ) VALUES (
            ${requestId}, ${actor.companyId}, ${documentNo}, 'PENDING', ${actor.userId}, ${actor.userId},
            ${policy.id}, ${policy.version_no}, ${JSON.stringify(policySnapshot)}::jsonb,
            ${command.subjectType}, ${command.subjectId}, ${subject.versionNo}, ${command.actionCode},
            ${subject.scope.scopeType}, ${subject.scope.scopeId},
            ${JSON.stringify(canonicalPayload)}::jsonb, ${command.payloadSchemaVersion}, ${payloadHash},
            ${actor.userId}, ${requestedAt.toISOString()}, 1, ${firstStep.approver_role_id},
            ${requestedAt.toISOString()}, ${asIso(slaDueAt)}, ${asIso(expiresAt)},
            ${command.supersedesApprovalRequestId ?? null}, ${actor.requestId}
          )
        `.execute(transaction);
      } catch (error) {
        if (pgErrorCode(error) === '23505') {
          throw new AppError(409, 'STATE_CONFLICT', 'An open approval request already exists');
        }
        throw error;
      }

      const response: ApprovalRequestCreated = {
        id: requestId,
        document_no: documentNo,
        status: 'PENDING',
        version_no: 1,
        approval_policy_id: policy.id,
        approval_policy_version_no: policy.version_no,
        subject_type: command.subjectType,
        subject_id: command.subjectId,
        subject_version_no: subject.versionNo,
        action_code: command.actionCode,
        scope_type: subject.scope.scopeType,
        scope_id: subject.scope.scopeId,
        payload_schema_version: command.payloadSchemaVersion,
        payload_hash: payloadHash,
        requested_by: actor.userId,
        requested_at: requestedAt.toISOString(),
        current_step_no: 1,
        current_approver_role_id: firstStep.approver_role_id,
        step_started_at: requestedAt.toISOString(),
        sla_due_at: asIso(slaDueAt),
        expires_at: asIso(expiresAt),
        supersedes_approval_request_id: command.supersedesApprovalRequestId ?? null,
        correlation_id: actor.requestId,
      };

      const evidence = {
        approval_request_id: response.id,
        status: response.status,
        version_no: response.version_no,
        approval_policy_id: response.approval_policy_id,
        approval_policy_version_no: response.approval_policy_version_no,
        subject_type: response.subject_type,
        subject_id: response.subject_id,
        subject_version_no: response.subject_version_no,
        action_code: response.action_code,
        scope_type: response.scope_type,
        scope_id: response.scope_id,
        payload_schema_version: response.payload_schema_version,
        payload_hash: response.payload_hash,
        current_step_no: response.current_step_no,
        current_approver_role_id: response.current_approver_role_id,
        requested_by: response.requested_by,
        requested_at: response.requested_at,
      } satisfies Record<string, JsonValue>;

      await this.audit.append(transaction, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'approval.requested',
        entityType: 'approval_request',
        entityId: requestId,
        requestId: actor.requestId,
        branchId: subject.scope.branchId ?? null,
        after: evidence,
      });
      await this.outbox.append(transaction, {
        companyId: actor.companyId,
        aggregateType: 'approval_request',
        aggregateId: requestId,
        eventType: 'approval.requested',
        requestId: actor.requestId,
        payload: evidence,
      });
      await this.idempotency.complete(transaction, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: response as unknown as JsonValue,
        resourceType: 'approval_request',
        resourceId: requestId,
      });
      return response;
    });
  }

  private validateCommand(
    actor: ActorContext,
    adapter: ApprovalSubjectAdapter,
    command: CreateApprovalRequestCommand,
  ): void {
    if (!uuidPattern.test(actor.requestId)) {
      throw AppError.validation('correlation_id', 'INVALID_UUID', 'Correlation ID must be a UUID');
    }
    if (!uuidPattern.test(command.subjectId)) {
      throw AppError.validation('subject_id', 'INVALID_UUID', 'Subject ID must be a UUID');
    }
    if (!Number.isInteger(command.payloadSchemaVersion) || command.payloadSchemaVersion < 1) {
      throw AppError.validation(
        'payload_schema_version',
        'POSITIVE_INTEGER_REQUIRED',
        'Payload schema version must be a positive integer',
      );
    }
    if (
      !adapter.supportsPayloadSchemaVersion(
        command.actionCode,
        command.payloadSchemaVersion,
      )
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval payload schema version is unsupported');
    }
    if (
      command.supersedesApprovalRequestId &&
      !uuidPattern.test(command.supersedesApprovalRequestId)
    ) {
      throw AppError.validation(
        'supersedes_approval_request_id',
        'INVALID_UUID',
        'Superseded approval request ID must be a UUID',
      );
    }
  }

  private async databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    const result = await sql<{ requested_at: Date }>`
      SELECT transaction_timestamp() AS requested_at
    `.execute(transaction);
    const requestedAt = result.rows[0]?.requested_at;
    if (!requestedAt) throw new Error('Database time was unavailable');
    return requestedAt;
  }

  private async authorizeIdentityAndPermission(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    permission: string,
  ): Promise<void> {
    const activeIdentity = await sql<{ active: boolean }>`
      SELECT true AS active
      FROM users user_account
      JOIN user_sessions session
        ON session.company_id = user_account.company_id AND session.user_id = user_account.id
      WHERE user_account.company_id = ${actor.companyId}
        AND user_account.id = ${actor.userId}
        AND user_account.active = true
        AND user_account.account_status = 'ACTIVE'
        AND user_account.deleted_at IS NULL
        AND session.id = ${actor.sessionId}
        AND session.status = 'ACTIVE'
        AND session.revoked_at IS NULL
        AND session.idle_expires_at > now()
        AND session.absolute_expires_at > now()
        AND session.security_epoch = ${actor.securityEpoch}
    `.execute(transaction);
    if (!activeIdentity.rows[0]) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is no longer valid');
    }

    if (!permission || !(await this.access.hasPermission(actor, permission, transaction))) {
      throw new AppError(403, 'FORBIDDEN', 'Approval request creation is not permitted');
    }
  }

  private async authorizeSubject(
    actor: ActorContext,
    adapter: ApprovalSubjectAdapter,
    context: ApprovalAdapterContext,
  ): Promise<void> {
    const scopes = await this.access.scopes(actor, context.transaction);
    const scope = context.subject.scope;
    if (
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        scope.branchId,
        scope.warehouseId,
        scope.counterId,
      )
    ) {
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval subject scope is not permitted');
    }
    if (!(await adapter.authorizeSubjectRead(context))) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval subject was not found');
    }
  }

  private async canonicalSubjectScope(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    scope: ApprovalSubjectScope,
  ): Promise<ApprovalSubjectScope> {
    if (!uuidPattern.test(scope.scopeId)) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject returned an invalid scope');
    }
    if (scope.scopeType === 'COMPANY') {
      if (scope.scopeId !== companyId) {
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval company scope is invalid');
      }
      return { scopeType: 'COMPANY', scopeId: companyId };
    }

    if (scope.scopeType === 'BRANCH') {
      const branch = await sql<{ id: string }>`
        SELECT id FROM branches WHERE company_id=${companyId} AND id=${scope.scopeId}
      `.execute(transaction);
      if (!branch.rows[0]) {
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Approval branch scope is invalid');
      }
      return { scopeType: 'BRANCH', scopeId: scope.scopeId, branchId: scope.scopeId };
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

  private validateSubjectVersion(
    adapter: ApprovalSubjectAdapter,
    subject: ApprovalSubjectState,
    expectedVersion: number | null | undefined,
  ): void {
    if (adapter.requiresSubjectVersion && expectedVersion === undefined) {
      throw AppError.validation(
        'expected_subject_version',
        'CURRENT_VERSION_REQUIRED',
        'Current subject version is required',
      );
    }
    if (subject.versionNo !== null && expectedVersion !== undefined && expectedVersion !== subject.versionNo) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Subject version is stale');
    }
    if (adapter.requiresSubjectVersion && subject.versionNo === null) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject has no version');
    }
  }

  private async readEffectivePolicyCandidates(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    module: string,
    actionCode: string,
    scope: ApprovalSubjectScope,
    requestedAt: Date,
  ): Promise<ApprovalPolicyRow[]> {
    const result = await sql<ApprovalPolicyRow>`
      SELECT id, company_id, module, action_code, scope_type, scope_id, condition_json,
             expires_after_minutes, effective_from, effective_to, version_no
      FROM approval_policies
      WHERE company_id = ${companyId}
        AND module = ${module}
        AND action_code = ${actionCode}
        AND active = true
        AND deleted_at IS NULL
        AND effective_from <= ${requestedAt.toISOString()}
        AND (effective_to IS NULL OR effective_to > ${requestedAt.toISOString()})
        AND (
          (scope_type = 'COMPANY' AND (scope_id IS NULL OR scope_id = ${companyId}))
          OR (scope_type = ${scope.scopeType} AND (scope_id IS NULL OR scope_id = ${scope.scopeId}))
        )
      ORDER BY id
      FOR SHARE
    `.execute(transaction);
    return result.rows;
  }

  private async resolveApplicablePolicy(
    adapter: ApprovalSubjectAdapter,
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    candidates: ApprovalPolicyRow[],
  ): Promise<ApprovalPolicyRow> {
    const matches: ApprovalPolicyRow[] = [];
    for (const candidate of candidates) {
      try {
        if (
          await adapter.matchesPolicyCondition(
            context,
            proposal,
            candidate.condition_json,
          )
        ) {
          matches.push(candidate);
        }
      } catch {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy condition is invalid');
      }
    }
    if (matches.length === 0) {
      throw new AppError(409, 'STATE_CONFLICT', 'No effective approval policy applies');
    }
    if (matches.length !== 1) {
      throw new AppError(409, 'STATE_CONFLICT', 'Multiple effective approval policies apply');
    }
    const policy = matches[0];
    if (!policy || policy.version_no < 1) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval policy is invalid');
    }
    return policy;
  }

  private async readAndValidateSteps(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    policyId: string,
  ): Promise<ApprovalPolicyStepRow[]> {
    const result = await sql<ApprovalPolicyStepRow>`
      SELECT id, step_no, approver_role_id, min_approvals, allow_self_approval, sla_minutes
      FROM approval_policy_steps
      WHERE company_id = ${companyId}
        AND approval_policy_id = ${policyId}
        AND active = true
        AND deleted_at IS NULL
      ORDER BY step_no, id
      FOR SHARE
    `.execute(transaction);
    const steps = result.rows;
    if (steps.length === 0) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval policy has no active steps');
    }
    for (const [index, step] of steps.entries()) {
      if (
        step.step_no !== index + 1 ||
        !step.approver_role_id ||
        step.min_approvals < 1 ||
        (step.sla_minutes !== null && step.sla_minutes < 1)
      ) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy steps are invalid');
      }
      const role = await sql<{ id: string }>`
        SELECT id
        FROM roles
        WHERE company_id = ${companyId}
          AND id = ${step.approver_role_id}
          AND active = true
          AND deleted_at IS NULL
        FOR SHARE
      `.execute(transaction);
      if (!role.rows[0]) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy approver role is unavailable');
      }
    }
    return steps;
  }

  private async validateSupersedes(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    command: CreateApprovalRequestCommand,
  ): Promise<void> {
    if (!command.supersedesApprovalRequestId) return;
    const predecessor = await sql<{
      status: string;
      subject_type: string;
      subject_id: string;
      action_code: string;
    }>`
      SELECT status, subject_type, subject_id, action_code
      FROM approval_requests
      WHERE company_id = ${companyId} AND id = ${command.supersedesApprovalRequestId}
      FOR SHARE
    `.execute(transaction);
    const row = predecessor.rows[0];
    if (
      !row ||
      !['RETURNED', 'REJECTED'].includes(row.status) ||
      row.subject_type !== command.subjectType ||
      row.subject_id !== command.subjectId ||
      row.action_code !== command.actionCode
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Superseded approval request is invalid');
    }
  }
}
