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
import { reasonCreateSchema } from './reason-code-creation.js';
import { REASON_CREATION_ACTION, REASON_CREATION_SUBJECT } from './reason-code-approval.adapter.js';

export const reasonCreationRequestSchema = reasonCreateSchema
  .extend({
    supersedes_approval_request_id: z
      .string()
      .uuid()
      .transform((v) => v.toLowerCase())
      .nullable()
      .optional()
      .default(null),
  })
  .strict();
const queuedSchema = z
  .object({
    approval_request_id: z.string().uuid(),
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
    reason_code_id: z.string().uuid(),
  })
  .strict();
export type ReasonCreationQueued = z.output<typeof queuedSchema>;
@Injectable()
export class ReasonCodeProposalService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly approvals: ApprovalRequestService,
  ) {}
  async propose(actor: ActorContext, key: string, body: unknown): Promise<ReasonCreationQueued> {
    const input = reasonCreationRequestSchema.parse(body);
    z.string().min(1).max(128).parse(key);
    return this.db.transaction().execute(async (trx) => {
      const session = await sql<{ id: string }>`SELECT s.id FROM user_sessions s
        JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
        WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
          AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
          AND s.idle_expires_at>now() AND s.absolute_expires_at>now() AND u.active=true AND u.deleted_at IS NULL
          AND u.account_status='ACTIVE' AND c.active=true FOR UPDATE OF s,u`.execute(trx);
      if (!session.rows[0])
        throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
      if (!(await this.access.hasPermission(actor, REASON_CREATION_ACTION, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
      if (!(await this.access.hasCompanyScope(actor, trx)))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'admin.reason_code.creation_request',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
      });
      if (claim.replay) {
        const receipt = queuedSchema.safeParse(claim.responseJson);
        if (
          !receipt.success ||
          claim.resourceType !== 'approval_request' ||
          claim.resourceId !== receipt.data.approval_request_id
        )
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stored proposal receipt is unavailable',
          );
        const visible = await sql<{
          id: string;
        }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId}
          AND id=${receipt.data.approval_request_id}::uuid AND requested_by=${actor.userId}
          AND subject_type=${REASON_CREATION_SUBJECT} AND subject_id=${receipt.data.reason_code_id}::uuid
          AND action_code=${REASON_CREATION_ACTION}`.execute(trx);
        if (!visible.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Approval request was not found');
        return receipt.data;
      }
      let reasonId: string = randomUUID();
      if (input.supersedes_approval_request_id) {
        const parent = (
          await sql<{
            subject_id: string;
            status: string;
          }>`SELECT subject_id,status FROM approval_requests
          WHERE company_id=${actor.companyId} AND id=${input.supersedes_approval_request_id}::uuid
            AND subject_type=${REASON_CREATION_SUBJECT} AND action_code=${REASON_CREATION_ACTION} FOR SHARE`.execute(
            trx,
          )
        ).rows[0];
        if (!parent || !['RETURNED', 'REJECTED'].includes(parent.status))
          throw new AppError(409, 'STATE_CONFLICT', 'Proposal predecessor is unavailable');
        reasonId = z.string().uuid().parse(parent.subject_id);
      }
      const { supersedes_approval_request_id, ...definition } = input;
      const result = await this.approvals.createWithinTransaction(
        trx,
        actor,
        this.idempotency.requestHash({
          domain: 'reason-creation',
          company: actor.companyId,
          actor: actor.userId,
          key,
        }),
        {
          subjectType: REASON_CREATION_SUBJECT,
          subjectId: reasonId,
          actionCode: REASON_CREATION_ACTION,
          proposedPayload: { ...definition, reason_code_id: reasonId },
          payloadSchemaVersion: 1,
          expectedSubjectVersion: null,
          supersedesApprovalRequestId: supersedes_approval_request_id,
        },
      );
      if (
        result.subject_id !== reasonId ||
        result.subject_type !== REASON_CREATION_SUBJECT ||
        result.action_code !== REASON_CREATION_ACTION ||
        result.scope_type !== 'COMPANY' ||
        result.scope_id !== actor.companyId ||
        result.requested_by !== actor.userId ||
        result.subject_version_no !== null ||
        result.payload_schema_version !== 1 ||
        result.status !== 'PENDING' ||
        result.version_no !== 1
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Proposal binding is unavailable');
      const receipt = queuedSchema.parse({
        approval_request_id: result.id,
        document_no: result.document_no,
        status: result.status,
        version_no: result.version_no,
        reason_code_id: reasonId,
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
