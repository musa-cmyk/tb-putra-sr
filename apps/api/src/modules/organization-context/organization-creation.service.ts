import { randomUUID } from 'node:crypto';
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
  organizationCreationRequestSchema,
  organizationCreationAction,
  organizationCreationSubject,
  organizationQueuedSchema,
  reservationLockKey,
  type OrganizationCreationQueued,
} from './organization-creation.js';

@Injectable()
export class OrganizationCreationService {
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
    key: string,
    body: unknown,
  ): Promise<OrganizationCreationQueued> {
    const input = organizationCreationRequestSchema(kind).parse(body);
    z.string().min(1).max(128).parse(key);
    const action = organizationCreationAction(kind),
      subjectType = organizationCreationSubject(kind);
    const branch = 'branch_id' in input ? input.branch_id : null;
    const warehouse = 'default_warehouse_id' in input ? input.default_warehouse_id : null;
    return this.db.transaction().execute(async (trx) => {
      const identity = await sql<{
        id: string;
      }>`SELECT s.id FROM user_sessions s JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
        JOIN companies c ON c.id=s.company_id WHERE s.id=${actor.sessionId} AND s.company_id=${actor.companyId}
        AND s.user_id=${actor.userId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now() AND u.active=true AND u.deleted_at IS NULL
        AND u.account_status='ACTIVE' AND c.active=true FOR UPDATE OF s,u`.execute(trx);
      if (!identity.rows[0])
        throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
      if (!(await this.access.hasPermission(actor, action, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
      if (
        !this.access.isContextAllowed(
          await this.access.scopes(actor, trx),
          actor.companyId,
          branch,
          warehouse,
        )
      )
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Parent scope is not permitted');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `admin.${kind}.creation_request`,
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
      });
      const adapter = this.registry.resolve(subjectType, action);
      if (claim.replay) {
        const parsed = organizationQueuedSchema.safeParse(claim.responseJson);
        if (
          !parsed.success ||
          claim.resourceType !== 'approval_request' ||
          claim.resourceId !== parsed.data.approval_request_id
        )
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stored proposal receipt is unavailable',
          );
        const visible = await sql<{
          id: string;
        }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId}
          AND id=${parsed.data.approval_request_id}::uuid AND requested_by=${actor.userId}
          AND subject_type=${subjectType} AND subject_id=${parsed.data.organization_id}::uuid AND action_code=${action}`.execute(
          trx,
        );
        const subject = await adapter.readSubject(trx, {
          actor,
          subjectId: parsed.data.organization_id,
          actionCode: action,
        });
        if (
          !visible.rows[0] ||
          !subject ||
          !(await adapter.authorizeSubjectRead({
            transaction: trx,
            actor,
            actionCode: action,
            subjectId: parsed.data.organization_id,
            subject,
          }))
        )
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');
        return parsed.data; // Original admission receipt, not a claim about current approval status.
      }
      let organizationId: string = randomUUID();
      // Serialize predecessor and code admission checks, not merely the final INSERT.
      // Never lock a live predecessor after this key: checker order is request -> code.
      const lock = reservationLockKey({
        id: organizationId,
        company_id: actor.companyId,
        kind,
        code: input.code,
        branch_id: branch,
        default_warehouse_id: warehouse,
      });
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0))`.execute(trx);
      // Validate parents before the anchor's FK insert, so hidden/missing parents
      // produce a scoped error rather than an ambiguous database failure.
      if (kind !== 'branch') {
        const parent = await sql<{ id: string }>`SELECT id FROM branches
          WHERE company_id=${actor.companyId} AND id=${branch}::uuid
          AND active=true AND deleted_at IS NULL FOR SHARE`.execute(trx);
        if (!parent.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Parent branch was not found');
      }
      if (kind === 'counter') {
        const parent = await sql<{ id: string }>`SELECT id FROM warehouses
          WHERE company_id=${actor.companyId} AND branch_id=${branch}::uuid
          AND id=${warehouse}::uuid AND active=true AND deleted_at IS NULL FOR SHARE`.execute(trx);
        if (!parent.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Parent warehouse was not found');
      }
      if (input.supersedes_approval_request_id) {
        const previous = (
          await sql<{
            subject_id: string;
            status: string;
          }>`SELECT subject_id,status FROM approval_requests
          WHERE company_id=${actor.companyId} AND id=${input.supersedes_approval_request_id}::uuid
          AND subject_type=${subjectType} AND action_code=${action} AND status IN ('RETURNED','REJECTED') FOR SHARE`.execute(
            trx,
          )
        ).rows[0];
        if (!previous || !['RETURNED', 'REJECTED'].includes(previous.status))
          throw new AppError(409, 'STATE_CONFLICT', 'Proposal predecessor is unavailable');
        organizationId = z.string().uuid().parse(previous.subject_id);
        const superseded = await sql<{
          used: boolean;
        }>`SELECT EXISTS(SELECT 1 FROM approval_requests
          WHERE company_id=${actor.companyId} AND supersedes_approval_request_id=${input.supersedes_approval_request_id}::uuid) AS used`.execute(
          trx,
        );
        if (superseded.rows[0]?.used !== false)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Proposal predecessor has already been superseded',
          );
      } else {
        // Immutable anchor only; ordinary organization readers never join this table.
        await sql`INSERT INTO organization_creation_subjects(id,company_id,kind,code,branch_id,default_warehouse_id,created_by)
          VALUES (${organizationId},${actor.companyId},${kind},${input.code},${branch}::uuid,${warehouse}::uuid,${actor.userId})`.execute(
          trx,
        );
      }
      const { supersedes_approval_request_id, ...definition } = input;
      const result = await this.approvals.createWithinTransaction(
        trx,
        actor,
        this.idempotency.requestHash({
          domain: 'organization-creation',
          company: actor.companyId,
          actor: actor.userId,
          key,
        }),
        {
          subjectType,
          subjectId: organizationId,
          actionCode: action,
          proposedPayload: { ...definition, organization_id: organizationId },
          payloadSchemaVersion: 1,
          expectedSubjectVersion: null,
          supersedesApprovalRequestId: supersedes_approval_request_id,
        },
      );
      const expectedScope =
        kind === 'branch' ? actor.companyId : kind === 'warehouse' ? branch : warehouse;
      if (
        result.subject_id !== organizationId ||
        result.subject_type !== subjectType ||
        result.action_code !== action ||
        result.scope_id !== expectedScope ||
        result.scope_type !==
          (kind === 'branch' ? 'COMPANY' : kind === 'warehouse' ? 'BRANCH' : 'WAREHOUSE') ||
        result.requested_by !== actor.userId ||
        result.subject_version_no !== null ||
        result.payload_schema_version !== 1 ||
        result.status !== 'PENDING' ||
        result.version_no !== 1
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Organization approval binding differs');
      const receipt = organizationQueuedSchema.parse({
        approval_request_id: result.id,
        document_no: result.document_no,
        status: result.status,
        version_no: result.version_no,
        organization_id: organizationId,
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
