import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  ApprovalAction,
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
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import type {
  ApprovalAdapterContext,
  ApprovalSubjectActivationResult,
  ApprovalSubjectAdapter,
  ApprovalSubjectState,
} from './approval-subject-adapter.js';
import {
  ApprovalSubjectAdapterRegistry,
  OWNER_DIRECT_PERMISSION,
} from './approval-subject-adapter.js';
import { canonicalApprovalSubjectScope, type ApprovalScopePath } from './approval-scope.js';

const IDEMPOTENCY_SCOPE = 'F0B.CTL-03';
const openStatuses = new Set<ApprovalRequestStatus>(['PENDING', 'IN_REVIEW']);
const terminalStatusByAction: Partial<Record<ApprovalAction, ApprovalRequestStatus>> = {
  REJECT: 'REJECTED',
  RETURN: 'RETURNED',
  CANCEL: 'CANCELLED',
};
const auditActionByAction: Record<ApprovalAction, string> = {
  APPROVE: 'approval.action.approved',
  REJECT: 'approval.action.rejected',
  RETURN: 'approval.action.returned',
  CANCEL: 'approval.action.cancelled',
};
const canonicalCode = /^[a-z][a-z0-9_.-]{0,95}$/;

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
  proposed_payload_json: JsonValue;
  payload_schema_version: number;
  requested_by: string;
  current_step_no: number;
  current_approver_role_id: string | null;
  step_started_at: Date;
  sla_due_at: Date | null;
  expires_at: Date | null;
}

interface ApprovalStepSnapshot {
  step_no: number;
  approver_role_id: string;
  min_approvals: number;
  allow_self_approval: boolean;
  sla_minutes: number | null;
}

export interface RecordApprovalActionCommand {
  action: ApprovalAction;
  comment?: string | null;
  expectedVersion: number;
}

export interface ApprovalActionRecorded {
  action: {
    id: string;
    approval_request_id: string;
    step_no: number;
    actor_id: string;
    actor_role_id: string;
    action: ApprovalAction;
    comment: string | null;
    scope_type: ApprovalScopeType;
    scope_id: string;
    occurred_at: string;
    request_version_before: number;
    request_version_after: number;
  };
  approval: {
    id: string;
    document_no: string;
    status: ApprovalRequestStatus;
    version_no: number;
    current_step_no: number;
    current_approver_role_id: string | null;
    step_started_at: string;
    sla_due_at: string | null;
    decision_at: string | null;
  };
  subject: JsonValue;
  correlation_id: string;
}

interface ExpiredOutcome {
  expired: true;
}

function objectValue(value: JsonValue, label: string): Record<string, JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

function positiveInteger(value: JsonValue | undefined, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

function nonemptyString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(409, 'STATE_CONFLICT', `${label} is invalid`);
  }
  return value;
}

function normalizeComment(action: ApprovalAction, value: string | null | undefined): string | null {
  const comment = value?.trim() || null;
  if ((action === 'REJECT' || action === 'RETURN') && comment === null) {
    throw AppError.validation('comment', 'REQUIRED', `Comment is required for ${action}`);
  }
  return comment;
}

function replayResponse(value: JsonValue | undefined): ApprovalActionRecorded {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(409, 'STATE_CONFLICT', 'Stored idempotency response is invalid');
  }
  const response = value as Record<string, JsonValue>;
  if (
    !response.action ||
    typeof response.action !== 'object' ||
    Array.isArray(response.action) ||
    !response.approval ||
    typeof response.approval !== 'object' ||
    Array.isArray(response.approval) ||
    typeof response.correlation_id !== 'string'
  ) {
    throw new AppError(409, 'STATE_CONFLICT', 'Stored idempotency response is invalid');
  }
  return value as unknown as ApprovalActionRecorded;
}

@Injectable()
export class ApprovalActionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly registry: ApprovalSubjectAdapterRegistry,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async record(
    actor: ActorContext,
    approvalId: string,
    idempotencyKey: string,
    command: RecordApprovalActionCommand,
    domain?: {
      subjectType: string;
      subjectId: string;
      expectedVersion: number;
      permission: string;
    },
  ): Promise<ApprovalActionRecorded> {
    const comment = normalizeComment(command.action, command.comment);
    if (!Number.isInteger(command.expectedVersion) || command.expectedVersion < 1) {
      throw AppError.validation(
        'expected_version',
        'POSITIVE_INTEGER_REQUIRED',
        'Expected version must be a positive integer',
      );
    }
    const requestHash = this.idempotency.requestHash({
      actor_id: actor.userId,
      approval_id: approvalId,
      action: command.action,
      comment,
      expected_version: command.expectedVersion,
      ...(domain ? { domain } : {}),
    });

    try {
      const outcome = await this.db.transaction().execute(async (transaction) => {
        const claim = await this.idempotency.claim(transaction, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: IDEMPOTENCY_SCOPE,
          key: idempotencyKey,
          requestHash,
        });
        const row = await this.lockRequest(transaction, actor.companyId, approvalId);
        if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');

        await this.assertActiveIdentityAndPermission(transaction, actor);
        if (domain) {
          await this.assertActiveIdentityAndPermission(transaction, actor, domain.permission);
          if (row.subject_type !== domain.subjectType || row.subject_id !== domain.subjectId) {
            throw new AppError(409, 'STATE_CONFLICT', 'Approval subject lineage differs');
          }
        }
        if (claim.replay) {
          const replayAdapter = this.registry.resolve(row.subject_type, row.action_code);
          await this.authorizedSubject(transaction, actor, replayAdapter, row, false);
          return replayResponse(claim.responseJson);
        }

        const now = await this.databaseTime(transaction);
        if (row.expires_at && now >= row.expires_at && openStatuses.has(row.status)) {
          await this.materializeExpiration(transaction, actor, row, now);
          await this.idempotency.abandon(transaction, claim.id);
          return { expired: true } satisfies ExpiredOutcome;
        }
        if (!openStatuses.has(row.status)) {
          throw new AppError(409, 'STATE_CONFLICT', 'Approval request is terminal');
        }
        if (row.version_no !== command.expectedVersion) {
          throw new AppError(409, 'VERSION_CONFLICT', 'Approval request version is stale');
        }

        const adapter = this.registry.resolve(row.subject_type, row.action_code);
        const staleOutcomeAllowed =
          (command.action === 'RETURN' || command.action === 'REJECT') &&
          adapter.staleSubjectOutcomes?.includes(command.action) === true;
        const authorized = await this.authorizedSubject(
          transaction,
          actor,
          adapter,
          row,
          !staleOutcomeAllowed,
        );
        const domainData = authorized.context.subject.data;
        if (
          domain &&
          (!domainData ||
            typeof domainData !== 'object' ||
            !('version_no' in domainData) ||
            domainData.version_no !== domain.expectedVersion)
        ) {
          throw new AppError(409, 'VERSION_CONFLICT', 'Domain document version is stale');
        }

        const steps = this.policySteps(row.policy_snapshot_json);
        const step = steps.find((item) => item.step_no === row.current_step_no);
        if (!step || row.current_approver_role_id !== step.approver_role_id) {
          throw new AppError(409, 'STATE_CONFLICT', 'Approval request step is invalid');
        }
        await this.assertStepRole(transaction, actor, step.approver_role_id);
        // OWNER-DIRECT-01: only the Owner may approve their own request, and only with a reason.
        const ownerDirect = !step.allow_self_approval && row.requested_by === actor.userId;
        if (ownerDirect) {
          if (
            command.action !== 'APPROVE' ||
            !(await this.access.hasPermission(actor, OWNER_DIRECT_PERMISSION, transaction))
          )
            throw new AppError(403, 'FORBIDDEN', 'Maker cannot approve this request');
          if (comment === null)
            throw AppError.validation(
              'comment',
              'REQUIRED',
              'Tulis alasan untuk memberlakukan pengajuan sendiri.',
            );
        }
        await this.assertActorHasNotActed(transaction, actor, row);

        if (
          command.action === 'APPROVE' &&
          !adapter.supportsPayloadSchemaVersion(row.action_code, row.payload_schema_version)
        ) {
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Approval payload schema version is unsupported',
          );
        }

        let targetStatus = terminalStatusByAction[command.action] ?? 'IN_REVIEW';
        let nextStep = step;
        let finalApproval = false;
        if (command.action === 'APPROVE') {
          const existingApprovals = await this.approvalCount(transaction, row);
          if (existingApprovals + 1 >= step.min_approvals) {
            const laterStep = steps.find((item) => item.step_no === row.current_step_no + 1);
            if (laterStep) nextStep = laterStep;
            else {
              targetStatus = 'APPROVED';
              finalApproval = true;
            }
          }
        }

        let activation: ApprovalSubjectActivationResult | null = null;
        let activationContext = { ...authorized.context, ownerDirect };
        const projectReturn =
          command.action === 'RETURN' && adapter.projectReturnedOutcome !== undefined;
        if (finalApproval || projectReturn) {
          await this.acquireCanonicalSubjectLock(transaction, row);
          await adapter.acquireSubjectLock(activationContext);
          const refreshed = await this.authorizedSubject(transaction, actor, adapter, row);
          activationContext = { ...refreshed.context, ownerDirect };
          if (finalApproval)
            await adapter.validateProposal(
              activationContext,
              row.proposed_payload_json,
              row.payload_schema_version,
            );
        }

        const actionId = randomUUID();
        const versionAfter = row.version_no + 1;
        await sql`
          INSERT INTO approval_actions(
            id, company_id, occurred_at, approval_request_id, step_no, actor_id,
            actor_role_id, action, comment, scope_type, scope_id,
            request_version_before, request_version_after, correlation_id, owner_direct
          ) VALUES (
            ${actionId}, ${actor.companyId}, ${now.toISOString()}, ${row.id}, ${row.current_step_no},
            ${actor.userId}, ${step.approver_role_id}, ${command.action}, ${comment},
            ${row.scope_type}, ${row.scope_id}, ${row.version_no}, ${versionAfter}, ${actor.requestId},
            ${ownerDirect}
          )
        `.execute(transaction);

        if (finalApproval) {
          activation = await adapter.activateApprovedProposal(
            activationContext,
            row.proposed_payload_json,
            row.payload_schema_version,
          );
          await this.validateActivation(transaction, row, activation);
        }
        if (projectReturn && adapter.projectReturnedOutcome) {
          activation = await adapter.projectReturnedOutcome(activationContext, {
            approvalRequestId: row.id,
            comment: comment!,
          });
          await this.validateActivation(transaction, row, activation);
        }

        const terminal = !openStatuses.has(targetStatus);
        const advanced = command.action === 'APPROVE' && nextStep.step_no !== step.step_no;
        const stepStartedAt = advanced ? now : row.step_started_at;
        const slaDueAt = advanced ? this.addMinutes(now, nextStep.sla_minutes) : row.sla_due_at;
        const currentRoleId = terminal ? null : nextStep.approver_role_id;
        const currentStepNo = terminal ? row.current_step_no : nextStep.step_no;
        const decisionAt = terminal ? now : null;

        await sql`
          UPDATE approval_requests
          SET status=${targetStatus}, version_no=${versionAfter}, updated_at=${now.toISOString()},
              updated_by=${actor.userId}, current_step_no=${currentStepNo},
              current_approver_role_id=${currentRoleId},
              step_started_at=CASE
                WHEN ${advanced} THEN ${stepStartedAt.toISOString()}::timestamptz
                ELSE step_started_at
              END,
              sla_due_at=CASE
                WHEN ${advanced} THEN ${slaDueAt?.toISOString() ?? null}::timestamptz
                ELSE sla_due_at
              END,
              decision_at=${decisionAt?.toISOString() ?? null}
          WHERE company_id=${actor.companyId} AND id=${row.id}
        `.execute(transaction);

        const response: ApprovalActionRecorded = {
          action: {
            id: actionId,
            approval_request_id: row.id,
            step_no: row.current_step_no,
            actor_id: actor.userId,
            actor_role_id: step.approver_role_id,
            action: command.action,
            comment,
            scope_type: row.scope_type,
            scope_id: row.scope_id,
            occurred_at: now.toISOString(),
            request_version_before: row.version_no,
            request_version_after: versionAfter,
          },
          approval: {
            id: row.id,
            document_no: row.document_no,
            status: targetStatus,
            version_no: versionAfter,
            current_step_no: currentStepNo,
            current_approver_role_id: currentRoleId,
            step_started_at: stepStartedAt.toISOString(),
            sla_due_at: slaDueAt?.toISOString() ?? null,
            decision_at: decisionAt?.toISOString() ?? null,
          },
          subject: activation?.safeResult ?? authorized.summary,
          correlation_id: actor.requestId,
        };
        const evidence = this.actionEvidence(row, response);
        if (ownerDirect) {
          evidence.owner_direct = true;
          evidence.reason = comment;
        }
        if (
          staleOutcomeAllowed &&
          row.subject_version_no !== authorized.context.subject.versionNo
        ) {
          evidence.stale_subject_closed = true;
          evidence.frozen_subject_version_no = row.subject_version_no;
          evidence.current_subject_version_no = authorized.context.subject.versionNo;
          evidence.reason_code =
            command.action === 'RETURN' ? 'STALE_SUBJECT_RETURNED' : 'STALE_SUBJECT_REJECTED';
        }
        await this.audit.append(transaction, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: auditActionByAction[command.action],
          entityType: 'approval_request',
          entityId: row.id,
          requestId: actor.requestId,
          branchId: authorized.scope.branchId,
          before: {
            status: row.status,
            version_no: row.version_no,
            current_step_no: row.current_step_no,
          },
          after: evidence,
        });
        await this.outbox.append(transaction, {
          companyId: actor.companyId,
          aggregateType: 'approval_request',
          aggregateId: row.id,
          eventType: 'approval.action.recorded',
          requestId: actor.requestId,
          causationId: actionId,
          payload: evidence,
        });
        if (activation) {
          await this.audit.append(transaction, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: activation.audit.action,
            entityType: row.subject_type,
            entityId: row.subject_id,
            requestId: actor.requestId,
            branchId: authorized.scope.branchId,
            ...(activation.audit.before === undefined ? {} : { before: activation.audit.before }),
            ...(activation.audit.after === undefined ? {} : { after: activation.audit.after }),
          });
          await this.outbox.append(transaction, {
            companyId: actor.companyId,
            aggregateType: activation.event.aggregateType,
            aggregateId: activation.event.aggregateId,
            eventType: activation.event.eventType,
            requestId: actor.requestId,
            causationId: actionId,
            payload: activation.event.payload,
          });
        }
        await this.idempotency.complete(transaction, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: response as unknown as JsonValue,
          resourceType: 'approval_action',
          resourceId: actionId,
        });
        return response;
      });
      if ('expired' in outcome) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval request has expired');
      }
      return outcome;
    } catch (error) {
      if (
        error instanceof AppError &&
        ['FORBIDDEN', 'SCOPE_FORBIDDEN', 'RESOURCE_NOT_FOUND'].includes(error.code)
      ) {
        await this.auditDenial(actor, approvalId, command.action, error.code);
      }
      throw error;
    }
  }

  private async lockRequest(
    transaction: Transaction<DatabaseSchema>,
    companyId: string,
    approvalId: string,
  ): Promise<ApprovalRequestRow | undefined> {
    const result = await sql<ApprovalRequestRow>`
      SELECT id, company_id, document_no, status, version_no, approval_policy_id,
             approval_policy_version_no, policy_snapshot_json, subject_type, subject_id,
             subject_version_no, action_code, scope_type, scope_id, proposed_payload_json,
             payload_schema_version, requested_by, current_step_no, current_approver_role_id,
             step_started_at, sla_due_at, expires_at
      FROM approval_requests
      WHERE company_id=${companyId} AND id=${approvalId}
      FOR UPDATE
    `.execute(transaction);
    return result.rows[0];
  }

  private async databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    const result = await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(transaction);
    const now = result.rows[0]?.now;
    if (!now) throw new Error('Database time was unavailable');
    return now;
  }

  private async assertActiveIdentityAndPermission(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    permission = 'approval.action.create',
  ): Promise<void> {
    const identity = await sql<{ active: boolean }>`
      SELECT true AS active
      FROM users account
      JOIN user_sessions session
        ON session.company_id=account.company_id AND session.user_id=account.id
      WHERE account.company_id=${actor.companyId} AND account.id=${actor.userId}
        AND account.active=true AND account.account_status='ACTIVE' AND account.deleted_at IS NULL
        AND session.id=${actor.sessionId} AND session.status='ACTIVE' AND session.revoked_at IS NULL
        AND session.idle_expires_at>now() AND session.absolute_expires_at>now()
        AND session.security_epoch=${actor.securityEpoch}
    `.execute(transaction);
    if (!identity.rows[0]) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is no longer valid');
    }
    if (!(await this.access.hasPermission(actor, permission, transaction))) {
      throw new AppError(403, 'FORBIDDEN', 'Approval action permission is required');
    }
  }

  // Registered domain withdrawal uses the same request lock, expiry materialization,
  // identity/scope/version and evidence implementation as CTL-03. Outer domain
  // command owns idempotency; EXPIRED must be committed before exposing conflict.
  async cancelForDomainWithinTransaction(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    requestId: string,
    expectedVersion: number,
    reason: string,
  ): Promise<'EXPIRED' | 'CANCELLED'> {
    const row = await this.lockRequest(transaction, actor.companyId, requestId);
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request not found');
    const adapter = this.registry.resolve(row.subject_type, row.action_code),
      permission = adapter.domainCancellationPermission;
    if (!permission || !reason.trim())
      throw new AppError(409, 'STATE_CONFLICT', 'Domain cancellation is not supported');
    await this.assertActiveIdentityAndPermission(transaction, actor, permission);
    const authorized = await this.authorizedSubject(transaction, actor, adapter, row);
    const now = await this.databaseTime(transaction);
    if (row.expires_at && now >= row.expires_at && openStatuses.has(row.status)) {
      await this.materializeExpiration(transaction, actor, row, now);
      return 'EXPIRED';
    }
    if (!openStatuses.has(row.status))
      throw new AppError(409, 'STATE_CONFLICT', 'Approval request is terminal');
    if (row.version_no !== expectedVersion)
      throw new AppError(409, 'VERSION_CONFLICT', 'Approval request version is stale');
    const roles = await sql<{
      id: string;
    }>`SELECT r.id FROM user_roles ur JOIN roles r ON r.company_id=ur.company_id AND r.id=ur.role_id
      JOIN role_permissions rp ON rp.company_id=r.company_id AND rp.role_id=r.id JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.company_id=${actor.companyId} AND ur.user_id=${actor.userId} AND ur.effective_from<=now() AND (ur.effective_to IS NULL OR ur.effective_to>now())
      AND r.active AND r.deleted_at IS NULL AND p.code=${permission} AND rp.effect='ALLOW' ORDER BY r.id LIMIT 1`.execute(
      transaction,
    );
    if (!roles.rows[0])
      throw new AppError(403, 'FORBIDDEN', 'Domain cancellation role is required');
    const actionId = randomUUID(),
      after = row.version_no + 1;
    await sql`INSERT INTO approval_actions(id,company_id,occurred_at,approval_request_id,step_no,actor_id,actor_role_id,action,comment,scope_type,scope_id,request_version_before,request_version_after,correlation_id)
      VALUES(${actionId},${actor.companyId},${now.toISOString()},${row.id},${row.current_step_no},${actor.userId},${roles.rows[0].id},'CANCEL',${reason.trim()},${row.scope_type},${row.scope_id},${row.version_no},${after},${actor.requestId})`.execute(
      transaction,
    );
    await sql`UPDATE approval_requests SET status='CANCELLED',version_no=${after},decision_at=${now.toISOString()},updated_at=${now.toISOString()},updated_by=${actor.userId},current_approver_role_id=NULL WHERE company_id=${actor.companyId} AND id=${row.id}`.execute(
      transaction,
    );
    const evidence = {
      approval_action_id: actionId,
      action_code: row.action_code,
      action: 'CANCEL',
      policy_version_no: row.approval_policy_version_no,
      step_no: row.current_step_no,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      correlation_id: actor.requestId,
      version_before: row.version_no,
      version_after: after,
      approval_request_id: row.id,
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      status: 'CANCELLED',
      reason: reason.trim(),
      domain_permission: permission,
      action_id: actionId,
      request_version_before: row.version_no,
      request_version_after: after,
    };
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'approval.action.cancelled',
      branchId: authorized.scope.branchId,
      before: {
        status: row.status,
        version_no: row.version_no,
        current_step_no: row.current_step_no,
      },
      entityType: 'approval_request',
      entityId: row.id,
      requestId: actor.requestId,
      after: evidence,
    });
    await this.outbox.append(transaction, {
      companyId: actor.companyId,
      aggregateType: 'approval_request',
      aggregateId: row.id,
      eventType: 'approval.action.recorded',
      requestId: actor.requestId,
      causationId: actionId,
      payload: evidence,
    });
    return 'CANCELLED';
  }

  private async assertStepRole(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    roleId: string,
  ): Promise<void> {
    const role = await sql<{ id: string }>`
      SELECT role.id
      FROM user_roles assignment
      JOIN roles role
        ON role.company_id=assignment.company_id AND role.id=assignment.role_id
      WHERE assignment.company_id=${actor.companyId} AND assignment.user_id=${actor.userId}
        AND assignment.role_id=${roleId} AND assignment.effective_from<=now()
        AND (assignment.effective_to IS NULL OR assignment.effective_to>now())
        AND role.active=true AND role.deleted_at IS NULL
      LIMIT 1
    `.execute(transaction);
    if (!role.rows[0]) {
      throw new AppError(403, 'FORBIDDEN', 'Actor does not match the current approval step');
    }
  }

  private async authorizedSubject(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    adapter: ApprovalSubjectAdapter,
    row: ApprovalRequestRow,
    checkVersion = true,
  ): Promise<{
    context: ApprovalAdapterContext;
    scope: ApprovalScopePath;
    summary: JsonValue;
  }> {
    const read = await adapter.readSubject(transaction, {
      actor,
      subjectId: row.subject_id,
      actionCode: row.action_code,
    });
    if (!read || read.companyId !== actor.companyId) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval subject was not found');
    }
    const scope = await canonicalApprovalSubjectScope(transaction, actor.companyId, read.scope);
    if (scope.scopeType !== row.scope_type || scope.scopeId !== row.scope_id) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject scope no longer matches');
    }
    const scopes = await this.access.scopes(actor, transaction);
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
    const subject: ApprovalSubjectState = { ...read, scope };
    const context: ApprovalAdapterContext = {
      transaction,
      actor,
      actionCode: row.action_code,
      subjectId: row.subject_id,
      subject,
    };
    if (!(await adapter.authorizeSubjectRead(context))) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval subject was not found');
    }
    if (
      checkVersion &&
      row.subject_version_no !== null &&
      subject.versionNo !== row.subject_version_no
    ) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Approval subject version is stale');
    }
    if (adapter.requiresSubjectVersion && subject.versionNo === null) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject has no version');
    }
    return { context, scope, summary: await adapter.safeSubjectSummary(context) };
  }

  private policySteps(value: JsonValue): ApprovalStepSnapshot[] {
    const snapshot = objectValue(value, 'Approval policy snapshot');
    if (!Array.isArray(snapshot.steps) || snapshot.steps.length === 0) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval policy steps are invalid');
    }
    return snapshot.steps.map((value, index) => {
      const step = objectValue(value, 'Approval policy step');
      const stepNo = positiveInteger(step.step_no, 'Approval policy step number');
      const sla = step.sla_minutes;
      if (
        stepNo !== index + 1 ||
        typeof step.allow_self_approval !== 'boolean' ||
        !(sla === null || (typeof sla === 'number' && Number.isInteger(sla) && sla > 0))
      ) {
        throw new AppError(409, 'STATE_CONFLICT', 'Approval policy steps are invalid');
      }
      return {
        step_no: stepNo,
        approver_role_id: nonemptyString(step.approver_role_id, 'Approval policy approver role'),
        min_approvals: positiveInteger(step.min_approvals, 'Approval policy minimum approvals'),
        allow_self_approval: step.allow_self_approval,
        sla_minutes: sla,
      };
    });
  }

  private async assertActorHasNotActed(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    row: ApprovalRequestRow,
  ): Promise<void> {
    const result = await sql<{ id: string }>`
      SELECT id FROM approval_actions
      WHERE company_id=${actor.companyId} AND approval_request_id=${row.id}
        AND step_no=${row.current_step_no} AND actor_id=${actor.userId}
      LIMIT 1
    `.execute(transaction);
    if (result.rows[0]) {
      throw new AppError(409, 'STATE_CONFLICT', 'Actor has already acted on this approval step');
    }
  }

  private async approvalCount(
    transaction: Transaction<DatabaseSchema>,
    row: ApprovalRequestRow,
  ): Promise<number> {
    const result = await sql<{ count: string }>`
      SELECT count(*)::text AS count FROM approval_actions
      WHERE company_id=${row.company_id} AND approval_request_id=${row.id}
        AND step_no=${row.current_step_no} AND action='APPROVE'
    `.execute(transaction);
    return Number(result.rows[0]?.count ?? '0');
  }

  private async acquireCanonicalSubjectLock(
    transaction: Transaction<DatabaseSchema>,
    row: ApprovalRequestRow,
  ): Promise<void> {
    const key = `approval-subject:${row.company_id}:${row.subject_type}:${row.subject_id}`;
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(transaction);
  }

  private async validateActivation(
    transaction: Transaction<DatabaseSchema>,
    row: ApprovalRequestRow,
    activation: ApprovalSubjectActivationResult,
  ): Promise<void> {
    if (activation.subject.companyId !== row.company_id) {
      throw new AppError(409, 'STATE_CONFLICT', 'Activated subject company is invalid');
    }
    const scope = await canonicalApprovalSubjectScope(
      transaction,
      row.company_id,
      activation.subject.scope,
    );
    if (scope.scopeType !== row.scope_type || scope.scopeId !== row.scope_id) {
      throw new AppError(409, 'STATE_CONFLICT', 'Activated subject scope is invalid');
    }
    if (
      !canonicalCode.test(activation.audit.action) ||
      !canonicalCode.test(activation.event.aggregateType) ||
      !canonicalCode.test(activation.event.eventType) ||
      activation.event.aggregateId.length === 0 ||
      activation.event.eventType.startsWith('approval.')
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Approval subject evidence is invalid');
    }
    if (
      row.subject_version_no !== null &&
      (activation.subject.versionNo === null ||
        activation.subject.versionNo <= row.subject_version_no)
    ) {
      throw new AppError(409, 'STATE_CONFLICT', 'Activated subject version did not advance');
    }
  }

  private async materializeExpiration(
    transaction: Transaction<DatabaseSchema>,
    actor: ActorContext,
    row: ApprovalRequestRow,
    now: Date,
  ): Promise<void> {
    const versionAfter = row.version_no + 1;
    await sql`
      UPDATE approval_requests
      SET status='EXPIRED', version_no=${versionAfter}, current_approver_role_id=NULL,
          decision_at=${now.toISOString()}, updated_at=${now.toISOString()}, updated_by=${actor.userId}
      WHERE company_id=${actor.companyId} AND id=${row.id}
    `.execute(transaction);
    const evidence = {
      approval_request_id: row.id,
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      status: 'EXPIRED',
      version_no: versionAfter,
      approval_policy_version_no: row.approval_policy_version_no,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      expired_at: now.toISOString(),
    } satisfies Record<string, JsonValue>;
    await this.audit.append(transaction, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'approval.request.expired',
      entityType: 'approval_request',
      entityId: row.id,
      requestId: actor.requestId,
      after: evidence,
    });
    await this.outbox.append(transaction, {
      companyId: actor.companyId,
      aggregateType: 'approval_request',
      aggregateId: row.id,
      eventType: 'approval.expired',
      requestId: actor.requestId,
      payload: evidence,
    });
  }

  private actionEvidence(
    row: ApprovalRequestRow,
    response: ApprovalActionRecorded,
  ): Record<string, JsonValue> {
    return {
      approval_action_id: response.action.id,
      approval_request_id: row.id,
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      action_code: row.action_code,
      action: response.action.action,
      status: response.approval.status,
      version_before: response.action.request_version_before,
      version_after: response.action.request_version_after,
      policy_version_no: row.approval_policy_version_no,
      step_no: response.action.step_no,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      correlation_id: response.correlation_id,
    };
  }

  private async auditDenial(
    actor: ActorContext,
    approvalId: string,
    action: ApprovalAction,
    reason: string,
  ): Promise<void> {
    await this.db.transaction().execute((transaction) =>
      this.audit.append(transaction, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'approval.action.denied',
        entityType: 'approval_request',
        entityId: approvalId,
        requestId: actor.requestId,
        after: { action, reason },
      }),
    );
  }

  private addMinutes(value: Date, minutes: number | null): Date | null {
    return minutes === null ? null : new Date(value.getTime() + minutes * 60_000);
  }
}
