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
import { uuid } from './cash-payment-contract.js';
import {
  cashContextConfiguration,
  sequenceConfiguration,
  configProposalSchema,
  configurationCode,
  configurationQueued,
  type ConfigurationKind,
} from './payment-configuration-contract.js';
const actorSchema = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative(),
    requestId: z.string().min(1),
  })
  .strict();
@Injectable()
export class PaymentConfigurationProposalService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly approvals: ApprovalRequestService,
  ) {}
  proposeSequence(actor: ActorContext, key: string, body: unknown) {
    const { document_type: documentType, ...input } = sequenceConfiguration.parse(body);
    // SETUP-01: a receipt proposal keeps its original payload shape (no document_type), so it
    // hashes and approves exactly as before; other document types carry it explicitly.
    return this.propose(
      actor,
      key,
      'RECEIPT_SEQUENCE',
      documentType && documentType !== 'PAYMENT_RECEIPT'
        ? { ...input, document_type: documentType }
        : input,
      null,
    );
  }
  proposeContext(actor: ActorContext, key: string, methodId: string, body: unknown) {
    return this.propose(
      actor,
      key,
      'METHOD_CONTEXT',
      cashContextConfiguration.parse(body),
      uuid.parse(methodId),
    );
  }
  private async propose(
    rawActor: ActorContext,
    key: string,
    kind: ConfigurationKind,
    input: z.output<typeof sequenceConfiguration> | z.output<typeof cashContextConfiguration>,
    methodId: string | null,
  ) {
    const actor = Object.freeze(actorSchema.parse(rawActor)),
      code = configurationCode(kind);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          const current = await sql<{
            id: string;
          }>`SELECT s.id FROM user_sessions s JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id JOIN companies c ON c.id=s.company_id WHERE s.company_id=${actor.companyId} AND s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now() AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active FOR UPDATE OF s,u`.execute(
            trx,
          );
          if (!current.rows[0])
            throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
          if (!(await this.access.hasPermission(actor, code.action, trx)))
            throw new AppError(403, 'FORBIDDEN', 'Configuration permission required');
          let branch: string,
            counter: string | null = null;
          if ('counter_id' in input) {
            counter = input.counter_id;
            const result = await sql<{
              branch_id: string;
            }>`SELECT c.branch_id FROM counters c JOIN branches b ON b.company_id=c.company_id AND b.id=c.branch_id WHERE c.company_id=${actor.companyId} AND c.id=${counter}::uuid AND c.active AND c.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL FOR SHARE OF c,b NOWAIT`.execute(
              trx,
            );
            if (!result.rows[0])
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Configuration context not found');
            branch = uuid.parse(result.rows[0].branch_id);
          } else branch = input.branch_id;
          if (
            !this.access.isContextAllowed(
              await this.access.scopes(actor, trx),
              actor.companyId,
              branch,
              null,
              counter,
            )
          )
            throw new AppError(403, 'SCOPE_FORBIDDEN', 'Configuration scope required');
          const claim = await this.idempotency.claim(trx, {
            companyId: actor.companyId,
            actorId: actor.userId,
            scope: `payment.configuration.${kind}`,
            key,
            requestHash: this.idempotency.requestHash({
              actor: actor.userId,
              kind,
              input,
              methodId,
            }),
          });
          if (claim.replay) {
            const parsed = configurationQueued.safeParse(claim.responseJson);
            if (
              !parsed.success ||
              claim.resourceType !== 'approval_request' ||
              claim.resourceId !== parsed.data.approval_request_id
            )
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Stored configuration receipt unavailable',
              );
            const visible = await sql<{
              id: string;
            }>`SELECT a.id FROM approval_requests a JOIN payment_configuration_subjects p ON p.company_id=a.company_id AND p.id=a.subject_id WHERE a.company_id=${actor.companyId} AND a.id=${parsed.data.approval_request_id}::uuid AND a.document_no=${parsed.data.document_no} AND a.requested_by=${actor.userId} AND a.subject_type=${code.subject} AND a.action_code=${code.action} AND p.id=${parsed.data.configuration_id}::uuid AND p.kind=${kind} AND p.branch_id=${branch}::uuid AND p.counter_id IS NOT DISTINCT FROM ${counter}::uuid AND p.payment_method_id IS NOT DISTINCT FROM ${methodId}::uuid`.execute(
              trx,
            );
            if (visible.rows.length !== 1)
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Configuration proposal not found');
            return parsed.data;
          }
          const id = randomUUID();
          await sql`INSERT INTO payment_configuration_subjects(id,company_id,kind,branch_id,counter_id,payment_method_id,created_by) VALUES(${id},${actor.companyId},${kind},${branch},${counter},${methodId},${actor.userId})`.execute(
            trx,
          );
          const proposal = configProposalSchema.parse({
            ...input,
            kind,
            configuration_id: id,
            branch_id: branch,
            ...(kind === 'METHOD_CONTEXT' ? { payment_method_id: methodId } : {}),
          });
          const result = await this.approvals.createWithinTransaction(
            trx,
            actor,
            this.idempotency.requestHash({
              domain: 'payment-configuration',
              company: actor.companyId,
              actor: actor.userId,
              kind,
              key,
            }),
            {
              subjectType: code.subject,
              subjectId: id,
              actionCode: code.action,
              proposedPayload: proposal,
              payloadSchemaVersion: 1,
              expectedSubjectVersion: null,
            },
          );
          if (
            result.subject_id !== id ||
            result.subject_type !== code.subject ||
            result.action_code !== code.action ||
            result.requested_by !== actor.userId ||
            result.subject_version_no !== null ||
            result.payload_schema_version !== 1 ||
            result.status !== 'PENDING' ||
            result.version_no !== 1 ||
            result.scope_type !== (counter ? 'COUNTER' : 'BRANCH') ||
            result.scope_id !== (counter ?? branch)
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Configuration proposal binding unavailable',
            );
          const receipt = configurationQueued.parse({
            configuration_id: id,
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
          return receipt;
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Configuration schema unavailable');
      if (['23505', '23514', '55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Configuration state changed', false);
      throw error;
    }
  }
}
