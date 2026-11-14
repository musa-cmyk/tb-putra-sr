import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import type { OrganizationKind } from './organization-read.service.js';
import {
  organizationQueuedSchema,
  type OrganizationCreationQueued,
} from './organization-creation.js';
import {
  deactivationAction,
  deactivationSubject,
  deactivationRequestSchema,
} from './organization-deactivation.js';
@Injectable()
export class OrganizationDeactivationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly approvals: ApprovalRequestService,
    private readonly registry: ApprovalSubjectAdapterRegistry,
  ) {}
  async propose(
    actor: ActorContext,
    kind: OrganizationKind,
    id: string,
    key: string,
    expected: number,
    body: unknown,
  ): Promise<OrganizationCreationQueued> {
    id = z.string().uuid().parse(id).toLowerCase();
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483647).parse(expected);
    const input = deactivationRequestSchema.parse(body);
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    const action = deactivationAction(kind),
      subjectType = deactivationSubject(kind);
    return this.db.transaction().execute(async (trx) => {
      const identity = await sql<{
        id: string;
      }>`SELECT s.id FROM user_sessions s JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
        JOIN companies c ON c.id=s.company_id WHERE s.id=${actor.sessionId} AND s.company_id=${actor.companyId} AND s.user_id=${actor.userId}
        AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now() AND u.active=true AND u.deleted_at IS NULL
        AND u.account_status='ACTIVE' AND c.active=true FOR UPDATE OF s,u`.execute(trx);
      if (!identity.rows[0])
        throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
      if (!(await this.access.hasPermission(actor, action, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
      const adapter = this.registry.resolve(subjectType, action);
      const subject = await adapter.readSubject(trx, { actor, subjectId: id, actionCode: action });
      const context = subject
        ? { transaction: trx, actor, subjectId: id, actionCode: action, subject }
        : null;
      if (!context || !(await adapter.authorizeSubjectRead(context)))
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Organization was not found');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `admin.${kind}.deactivation_request`,
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, id, expected, input }),
      });
      if (claim.replay) {
        const parsed = organizationQueuedSchema.safeParse(claim.responseJson);
        if (
          !parsed.success ||
          parsed.data.organization_id !== id ||
          claim.resourceType !== 'approval_request' ||
          claim.resourceId !== parsed.data.approval_request_id
        )
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stored deactivation receipt is unavailable',
          );
        const visible = await sql<{
          id: string;
        }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId}
          AND id=${parsed.data.approval_request_id}::uuid AND subject_id=${id}::uuid AND subject_type=${subjectType}
          AND action_code=${action} AND requested_by=${actor.userId}`.execute(trx);
        if (!visible.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');
        return parsed.data; // Fresh authority, original receipt; no new deactivation or stale-version bypass.
      }
      await adapter.acquireSubjectLock(context);
      const result = await this.approvals.createWithinTransaction(
        trx,
        actor,
        this.idempotency.requestHash({
          domain: 'organization-deactivation',
          company: actor.companyId,
          actor: actor.userId,
          key,
        }),
        {
          subjectType,
          subjectId: id,
          actionCode: action,
          proposedPayload: {
            organization_id: id,
            expected_version: expected,
            comment: input.comment,
          },
          payloadSchemaVersion: 1,
          expectedSubjectVersion: expected,
          supersedesApprovalRequestId: input.supersedes_approval_request_id,
        },
      );
      if (
        result.subject_id !== id ||
        result.subject_type !== subjectType ||
        result.action_code !== action ||
        result.requested_by !== actor.userId ||
        result.subject_version_no !== expected ||
        result.payload_schema_version !== 1 ||
        result.status !== 'PENDING' ||
        result.version_no !== 1 ||
        result.scope_type !== kind.toUpperCase() ||
        result.scope_id !== id
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Deactivation proposal binding differs');
      const receipt = organizationQueuedSchema.parse({
        approval_request_id: result.id,
        document_no: result.document_no,
        status: result.status,
        version_no: result.version_no,
        organization_id: id,
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: receipt,
        resourceType: 'approval_request',
        resourceId: receipt.approval_request_id,
      });
      return receipt;
    });
  }
}
