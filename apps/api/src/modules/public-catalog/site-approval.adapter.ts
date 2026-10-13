import { Injectable, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { siteCommandMetadata, sitePublication } from './publication.schemas.js';
import { SitePublicationService, type SiteApprovalState } from './site-publication.service.js';

export const SITE_SUBJECT = 'public_site';
const inputSchema = z
  .object({
    expected_setting_versions: siteCommandMetadata.shape.expected_setting_versions,
    candidate: sitePublication.optional(),
  })
  .strict();
const frozenSchema = z
  .object({
    snapshot_id: z.string().uuid(),
    publish: z.boolean(),
    expected_setting_versions: siteCommandMetadata.shape.expected_setting_versions,
    baseline_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    dependency_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    candidate: sitePublication,
    maker_user_id: z.string().uuid(),
  })
  .strict();

@Injectable()
export class SiteApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = SITE_SUBJECT;
  readonly module = 'public';
  readonly supportedActionCodes = ['public.site.publish', 'public.site.unpublish'];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly staleSubjectOutcomes = ['RETURN', 'REJECT'] as const;
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: SitePublicationService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'public.site.publish';
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  async readSubject(
    transaction: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    if (input.subjectId.toLowerCase() !== input.actor.companyId.toLowerCase()) return null;
    const state = await this.service.approvalState(transaction, input.actor);
    return {
      companyId: input.actor.companyId,
      versionNo: state.version,
      scope: { scopeType: 'COMPANY' as const, scopeId: input.actor.companyId },
      data: state,
    };
  }
  private async canRead(context: ApprovalAdapterContext, proposal?: JsonValue) {
    const access = this.service.access;
    if (
      (await access.hasPermission(context.actor, 'public.site.read', context.transaction)) ||
      (await access.hasPermission(context.actor, 'public.site.publish', context.transaction))
    )
      return true;
    const roles = await access.roles(context.actor, context.transaction),
      ids = roles.flatMap((role) => (typeof role.id === 'string' ? [role.id] : []));
    if (!ids.length) return false;
    return Boolean(
      (
        await sql`SELECT r.id FROM approval_requests r,LATERAL jsonb_array_elements(r.policy_snapshot_json->'steps') step
      WHERE r.company_id=${context.actor.companyId} AND r.subject_type=${SITE_SUBJECT} AND r.subject_id=${context.subjectId}
      ${proposal === undefined ? sql`` : sql`AND r.proposed_payload_json=${JSON.stringify(proposal)}::jsonb`}
      AND step->>'approver_role_id' IN (${sql.join(ids)}) LIMIT 1`.execute(context.transaction)
      ).rows[0],
    );
  }
  authorizeSubjectRead(context: ApprovalAdapterContext) {
    return this.canRead(context);
  }
  async canonicalizeProposal(context: ApprovalAdapterContext, input: unknown): Promise<JsonValue> {
    const command = inputSchema.parse(input),
      state = context.subject.data as SiteApprovalState,
      publish = context.actionCode === 'public.site.publish';
    if (publish !== Boolean(command.candidate))
      throw AppError.validation('candidate', 'INVALID_ACTION', 'Candidate hanya untuk PUBLISH');
    const candidate = await this.service.approvalCandidate(
      context.transaction,
      context.actor,
      publish ? command.candidate : state.candidate,
    );
    this.service.assertApprovalPriceUnchanged(state, candidate);
    return {
      snapshot_id: randomUUID(),
      publish,
      expected_setting_versions: command.expected_setting_versions,
      baseline_sha256: state.baseline_sha256,
      dependency_sha256: await this.service.approvalDependencies(
        context.transaction,
        context.actor,
        candidate,
      ),
      candidate,
      maker_user_id: context.actor.userId,
    };
  }
  async validateProposal(context: ApprovalAdapterContext, input: JsonValue, version: number) {
    if (version !== 1)
      throw new AppError(409, 'STATE_CONFLICT', 'Versi proposal publikasi tidak didukung');
    const frozen = frozenSchema.parse(input),
      state = context.subject.data as SiteApprovalState;
    if (
      frozen.publish !== (context.actionCode === 'public.site.publish') ||
      state.baseline_sha256 !== frozen.baseline_sha256 ||
      this.service.idempotency.requestHash(state.versions) !==
        this.service.idempotency.requestHash(frozen.expected_setting_versions)
    )
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Konfigurasi berubah. Muat ulang dan buat pengajuan baru',
      );
    const maker = { ...context.actor, userId: frozen.maker_user_id };
    const active =
      await sql`SELECT id FROM users WHERE company_id=${maker.companyId} AND id=${maker.userId} AND active AND account_status='ACTIVE' AND deleted_at IS NULL FOR SHARE`.execute(
        context.transaction,
      );
    if (!active.rows[0])
      throw new AppError(403, 'FORBIDDEN', 'Akun pembuat pengajuan tidak lagi aktif');
    await this.service.authorizePublisher(context.transaction, maker);
    await this.service.approvalCandidate(context.transaction, maker, frozen.candidate);
    this.service.assertApprovalPriceUnchanged(state, frozen.candidate);
    const dependency = await this.service.approvalDependencies(
      context.transaction,
      context.actor,
      frozen.candidate,
    );
    if (dependency !== frozen.dependency_sha256)
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Data publik terkait berubah. Buat pengajuan baru',
      );
  }
  matchesPolicyCondition(
    _context: ApprovalAdapterContext,
    _proposal: JsonValue,
    condition: JsonValue,
  ) {
    if (
      !condition ||
      Array.isArray(condition) ||
      typeof condition !== 'object' ||
      Object.keys(condition).length
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Kondisi policy publikasi belum didukung');
    return Promise.resolve(true);
  }
  safeSubjectSummary(context: ApprovalAdapterContext): Promise<JsonValue> {
    const state = context.subject.data as SiteApprovalState;
    return Promise.resolve({
      company_id: context.actor.companyId,
      version_no: state.version,
      enabled: state.enabled,
    });
  }
  async renderSafeProposedChange(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
  ): Promise<JsonValue> {
    if (!(await this.canRead(context, proposal)))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pengajuan tidak ditemukan');
    const frozen = frozenSchema.parse(proposal);
    return {
      action: frozen.publish ? 'PUBLISH' : 'UNPUBLISH',
      candidate: frozen.publish ? frozen.candidate : null,
      expected_setting_versions: frozen.expected_setting_versions,
    };
  }
  async acquireSubjectLock(context: ApprovalAdapterContext) {
    await this.service.lockApproval(context.transaction, context.actor.companyId);
    await sql`SELECT id FROM company_settings WHERE company_id=${context.actor.companyId} AND setting_key LIKE 'public_site.%' AND active AND deleted_at IS NULL ORDER BY setting_key,id FOR UPDATE`.execute(
      context.transaction,
    );
    await sql`SELECT id FROM company_hostnames WHERE company_id=${context.actor.companyId} AND site_type='PUBLIC' ORDER BY id FOR SHARE`.execute(
      context.transaction,
    );
  }
  async activateApprovedProposal(
    context: ApprovalAdapterContext,
    proposal: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(context, proposal, version);
    const frozen = frozenSchema.parse(proposal),
      state = context.subject.data as SiteApprovalState;
    const effect = await this.service.applyInTransaction(
      context.transaction,
      context.actor,
      state.version,
      frozen.expected_setting_versions,
      frozen.publish,
      frozen.candidate,
      true,
    );
    return {
      subject: { ...context.subject, versionNo: effect.result.version_no, data: effect.result },
      safeResult: { ...effect.result },
      audit: {
        action: frozen.publish ? 'public.site.published' : 'public.site.unpublished',
        before: effect.before,
        after: effect.after,
      },
      event: {
        aggregateType: SITE_SUBJECT,
        aggregateId: context.actor.companyId,
        eventType: frozen.publish ? 'public.site.published' : 'public.site.unpublished',
        payload: {
          version_no: effect.result.version_no,
          enabled: effect.result.enabled,
          affected_setting_keys: effect.affected,
        },
      },
    };
  }
}
