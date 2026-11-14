import { Injectable } from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import {
  ApprovalRequestService,
  type ApprovalRequestCreated,
} from '../approvals/approval-request.service.js';
import { SitePublicationService } from './site-publication.service.js';
import { SITE_SUBJECT } from './site-approval.adapter.js';
import { siteApprovalRequest } from './publication.schemas.js';
import { z as validator } from 'zod';

@Injectable()
export class SiteApprovalRequestService {
  constructor(
    readonly site: SitePublicationService,
    readonly requests: ApprovalRequestService,
  ) {}
  async create(
    actor: ActorContext,
    key: string,
    version: number,
    input: z.infer<typeof siteApprovalRequest>,
  ): Promise<ApprovalRequestCreated> {
    const command = siteApprovalRequest.parse(input);
    if (version < 1)
      throw new AppError(409, 'STATE_CONFLICT', 'Persetujuan publikasi pertama belum didukung');
    return this.site.db.transaction().execute(async (trx) => {
      const identity =
        await sql`SELECT account.id FROM users account JOIN user_sessions session ON session.company_id=account.company_id AND session.user_id=account.id
        WHERE account.company_id=${actor.companyId} AND account.id=${actor.userId} AND account.active AND account.account_status='ACTIVE' AND account.deleted_at IS NULL
        AND session.id=${actor.sessionId} AND session.status='ACTIVE' AND session.revoked_at IS NULL AND session.idle_expires_at>now() AND session.absolute_expires_at>now() AND session.security_epoch=${actor.securityEpoch}`.execute(
          trx,
        );
      if (!identity.rows[0])
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi tidak lagi sah');
      await this.site.authorizePublisher(trx, actor);
      // Same request -> subject lock order as F0-B decisions, avoiding a supersedes deadlock.
      if (command.supersedes_approval_request_id)
        await sql`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND id=${command.supersedes_approval_request_id} FOR SHARE`.execute(
          trx,
        );
      await this.site.lockApproval(trx, actor.companyId);
      const claim = await this.site.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'PUBLIC.SITE.REQUEST',
        key,
        requestHash: this.site.idempotency.requestHash({
          actor: actor.userId,
          version,
          action: command.action,
          settings: command.expected_setting_versions,
          candidate: command.action === 'PUBLISH' ? command.candidate : null,
          supersedes: command.supersedes_approval_request_id ?? null,
        }),
      });
      if (claim.replay) {
        const receipt = claim.responseJson as unknown as ApprovalRequestCreated;
        if (
          claim.responseCode !== 201 ||
          receipt?.requested_by !== actor.userId ||
          receipt?.subject_id !== actor.companyId ||
          receipt?.subject_type !== SITE_SUBJECT
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Receipt tersimpan tidak sah');
        // A replay returns evidence, never revalidates masters as if it were a new activation.
        // Scope is checked against the frozen references for both actions.
        const stored = (
          await sql<{
            branch_ids: unknown;
          }>`SELECT proposed_payload_json->'candidate'->'price_policy'->'branch_ids' branch_ids FROM approval_requests WHERE company_id=${actor.companyId} AND id=${receipt.id} AND requested_by=${actor.userId}`.execute(
            trx,
          )
        ).rows[0];
        const branches = validator.array(validator.string().uuid()).safeParse(stored?.branch_ids);
        if (!branches.success)
          throw new AppError(409, 'STATE_CONFLICT', 'Referensi receipt tidak sah');
        const scopes = await this.site.access.scopes(actor, trx);
        if (
          branches.data.some(
            (id) => !this.site.access.isContextAllowed(scopes, actor.companyId, id),
          )
        )
          throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cakupan referensi pengajuan tidak diizinkan');
        return receipt;
      }
      const result = await this.requests.createWithinTransaction(trx, actor, key, {
        subjectType: SITE_SUBJECT,
        subjectId: actor.companyId,
        actionCode: command.action === 'PUBLISH' ? 'public.site.publish' : 'public.site.unpublish',
        expectedSubjectVersion: version,
        payloadSchemaVersion: 1,
        proposedPayload: {
          expected_setting_versions: command.expected_setting_versions,
          ...(command.action === 'PUBLISH' ? { candidate: command.candidate } : {}),
        },
        ...(command.supersedes_approval_request_id
          ? { supersedesApprovalRequestId: command.supersedes_approval_request_id }
          : {}),
      });
      await this.site.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result as unknown as JsonValue,
        resourceType: 'approval_request',
        resourceId: result.id,
      });
      return result;
    });
  }
}
