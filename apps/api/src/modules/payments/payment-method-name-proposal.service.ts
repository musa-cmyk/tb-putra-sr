import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { uuid } from './cash-payment-contract.js';
import { paymentMethodNameInput } from './payment-method-name.service.js';
import {
  PaymentMethodNameApprovalAdapter,
  PAYMENT_METHOD_NAME_SUBJECT,
  PAYMENT_METHOD_NAME_ACTION,
  paymentMethodNameProposal,
} from './payment-method-name-approval.adapter.js';
import { paymentMethodRecord } from './payment-method-read.service.js';
export const nameCorrectionRequestInput = paymentMethodNameInput
  .extend({
    expected_version: z.number().int().positive().max(2147483646),
    supersedes_approval_request_id: uuid.nullable().optional().default(null),
  })
  .strict();
export const nameCorrectionQueued = z
  .object({
    method_id: uuid,
    subject_version_no: z.number().int().positive(),
    approval_request_id: uuid,
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
  })
  .strict();
@Injectable()
export class PaymentMethodNameProposalService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly approvals: ApprovalRequestService,
    private readonly adapter: PaymentMethodNameApprovalAdapter,
  ) {}
  async propose(actor: ActorContext, rawId: string, key: string, expected: number, raw: unknown) {
    const id = uuid.parse(rawId),
      input = nameCorrectionRequestInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    if (input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('serializable')
        .execute(async (trx) => {
          const session = await sql<{
            id: string;
          }>`SELECT s.id FROM user_sessions s JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
          WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId} AND s.security_epoch=${actor.securityEpoch}
          AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
          AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active FOR UPDATE OF s,u NOWAIT`.execute(
            trx,
          );
          if (session.rows.length !== 1)
            throw new AppError(
              401,
              'AUTH_SESSION_REVOKED',
              'Current authenticated session required',
            );
          if (!(await this.access.hasPermission(actor, PAYMENT_METHOD_NAME_ACTION, trx)))
            throw new AppError(403, 'FORBIDDEN', 'Name correction permission required');
          const subject = await this.adapter.readSubject(trx, {
            actor,
            subjectId: id,
            actionCode: PAYMENT_METHOD_NAME_ACTION,
          });
          if (!subject) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment method not found');
          const context = {
            transaction: trx,
            actor,
            subjectId: id,
            actionCode: PAYMENT_METHOD_NAME_ACTION,
            subject,
          };
          if (!(await this.adapter.authorizeSubjectRead(context)))
            throw new AppError(
              403,
              'SCOPE_FORBIDDEN',
              'Name correction subject outside current authority',
            );
          const claim = await this.idempotency.claim(trx, {
            companyId: actor.companyId,
            actorId: actor.userId,
            scope: 'master.payment_method.name_correction_request',
            key,
            requestHash: this.idempotency.requestHash({ actor: actor.userId, id, input }),
          });
          if (claim.replay) {
            const receipt = nameCorrectionQueued.safeParse(claim.responseJson);
            if (
              !receipt.success ||
              claim.resourceType !== 'approval_request' ||
              claim.resourceId !== receipt.data.approval_request_id ||
              receipt.data.method_id !== id ||
              receipt.data.subject_version_no !== expected
            )
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Stored correction proposal receipt unavailable',
              );
            const visible = await sql<{
              id: string;
            }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND id=${receipt.data.approval_request_id}::uuid
            AND document_no=${receipt.data.document_no} AND requested_by=${actor.userId} AND subject_type=${PAYMENT_METHOD_NAME_SUBJECT} AND subject_id=${id}::uuid
            AND action_code=${PAYMENT_METHOD_NAME_ACTION} AND scope_type='COMPANY' AND scope_id=${actor.companyId}::uuid AND subject_version_no=${expected}
            AND payload_schema_version=1 AND proposed_payload_json->>'name'=${input.name} AND proposed_payload_json->>'comment'=${input.comment}
            AND proposed_payload_json->>'meaning_unchanged'='true'`.execute(trx);
            if (
              visible.rows.length !== 1 ||
              visible.rows[0]!.id !== receipt.data.approval_request_id
            )
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Correction proposal not found');
            return receipt.data; // Original PENDING-at-creation receipt, not live approval status.
          }
          if (subject.versionNo !== expected)
            throw new AppError(409, 'VERSION_CONFLICT', 'Current method version required');
          const current = paymentMethodRecord.parse(subject.data),
            { supersedes_approval_request_id, ...definition } = input;
          const proposal = paymentMethodNameProposal.parse({
            ...definition,
            method_id: id,
            previous_name: current.name,
          });
          const result = await this.approvals.createWithinTransaction(
            trx,
            actor,
            this.idempotency.requestHash({
              domain: 'payment-method-name',
              company: actor.companyId,
              actor: actor.userId,
              id,
              key,
            }),
            {
              subjectType: PAYMENT_METHOD_NAME_SUBJECT,
              subjectId: id,
              actionCode: PAYMENT_METHOD_NAME_ACTION,
              expectedSubjectVersion: expected,
              proposedPayload: proposal,
              payloadSchemaVersion: 1,
              supersedesApprovalRequestId: supersedes_approval_request_id,
            },
          );
          if (
            result.subject_type !== PAYMENT_METHOD_NAME_SUBJECT ||
            result.subject_id !== id ||
            result.subject_version_no !== expected ||
            result.action_code !== PAYMENT_METHOD_NAME_ACTION ||
            result.scope_type !== 'COMPANY' ||
            result.scope_id !== actor.companyId ||
            result.requested_by !== actor.userId ||
            result.payload_schema_version !== 1 ||
            result.payload_hash !== this.idempotency.requestHash(proposal) ||
            result.status !== 'PENDING' ||
            result.version_no !== 1
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Canonical correction approval binding unavailable',
            );
          const receipt = nameCorrectionQueued.parse({
            method_id: id,
            subject_version_no: expected,
            approval_request_id: result.id,
            document_no: result.document_no,
            status: result.status,
            version_no: result.version_no,
          });
          await this.idempotency.complete(trx, {
            id: claim.id,
            actorId: actor.userId,
            responseCode: 201,
            responseJson: receipt,
            resourceType: 'approval_request',
            resourceId: receipt.approval_request_id,
          });
          if (
            !(await this.access.hasPermission(actor, PAYMENT_METHOD_NAME_ACTION, trx)) ||
            !(await this.adapter.authorizeSubjectRead(context))
          )
            throw new AppError(403, 'FORBIDDEN', 'Correction authority changed');
          return receipt;
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Correction proposal schema unavailable');
      if (['23505', '55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Correction proposal state changed');
      throw error;
    }
  }
}
