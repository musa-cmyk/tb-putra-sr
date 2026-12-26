import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalSubjectAdapter,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
} from '../approvals/approval-subject-adapter.js';
import { MigrationDemoService, type Batch } from './migration.service.js';
import { stableJson } from './migration.schemas.js';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const proposalSchema = z
  .object({
    snapshot_id: z.string().uuid(),
    maker_user_id: z.string().uuid(),
    snapshot: z
      .object({
        file_id: z.string().uuid(),
        file_sha256: hash,
        mapping_id: z.string().uuid(),
        mapping_version: z.literal(1),
        transform_version: z.literal(1),
        rows_sha256: hash,
        dependencies_sha256: hash,
      })
      .strict(),
  })
  .strict();
@Injectable()
export class MigrationApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = 'migration_batch';
  readonly module = 'migration';
  readonly supportedActionCodes = ['migration.batch.approve'];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly domainCancellationPermission = 'migration.manage';
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: MigrationDemoService,
  ) {}
  onModuleInit() {
    this.registry.register(this);
  }
  makerPermission() {
    return 'migration.validate';
  }
  supportsPayloadSchemaVersion(_action: string, version: number) {
    return version === 1;
  }
  async readSubject(
    trx: ApprovalAdapterContext['transaction'],
    input: { actor: ApprovalAdapterContext['actor']; subjectId: string },
  ) {
    if (!this.service.files.enabled) return null;
    const row = (
      await sql<Batch>`SELECT * FROM migration_batches WHERE company_id=${input.actor.companyId} AND id=${input.subjectId}::uuid`.execute(
        trx,
      )
    ).rows[0];
    return row
      ? {
          companyId: row.company_id,
          versionNo: row.version_no,
          scope: { scopeType: 'COMPANY' as const, scopeId: row.company_id },
          data: row,
        }
      : null;
  }
  async authorizeSubjectRead(ctx: ApprovalAdapterContext) {
    try {
      await this.service.authorize(ctx.transaction, ctx.actor, 'migration.read');
      return true;
    } catch (e) {
      if (e instanceof AppError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(e.code)) return false;
      throw e;
    }
  }
  canonicalizeProposal(ctx: ApprovalAdapterContext, raw: unknown): Promise<JsonValue> {
    const p = proposalSchema.parse(raw),
      b = ctx.subject.data as Batch;
    if (p.maker_user_id !== b.created_by)
      throw new AppError(409, 'STATE_CONFLICT', 'Pembuat snapshot tidak cocok');
    return Promise.resolve(p);
  }
  async validateProposal(ctx: ApprovalAdapterContext, raw: JsonValue, version: number) {
    if (version !== 1) throw new AppError(409, 'STATE_CONFLICT', 'Versi proposal belum didukung');
    const p = proposalSchema.parse(raw),
      b = ctx.subject.data as Batch;
    await this.service.authorize(
      ctx.transaction,
      ctx.actor,
      ctx.actor.userId === b.created_by ? 'migration.validate' : 'migration.approve',
    );
    if (b.status !== 'NEEDS_REVIEW' || p.maker_user_id !== b.created_by)
      throw new AppError(409, 'STATE_CONFLICT', 'Batch tidak menunggu tinjauan');
    const rows = await this.service.rows(ctx.transaction, b);
    if (!rows.length || rows.length > 100 || rows.some((r) => r.validation_status !== 'VALID'))
      throw new AppError(409, 'STATE_CONFLICT', 'Staging tidak valid');
    await this.service.checkRows(ctx.transaction, ctx.actor, rows, true);
    const current = await this.service.snapshot(ctx.transaction, ctx.actor, b, rows);
    if (stableJson(current) !== stableJson(p.snapshot))
      throw new AppError(409, 'STATE_CONFLICT', 'Sumber atau referensi berubah');
    const f = await this.service.file(ctx.transaction, ctx.actor, b.file_id!);
    await this.service.files.get(f.storage_key, {
      sha256: f.sha256,
      byte_size: Number(f.byte_size),
    });
  }
  matchesPolicyCondition(_ctx: ApprovalAdapterContext, _raw: JsonValue, condition: JsonValue) {
    return Promise.resolve(
      stableJson(condition) === stableJson({ always: true }) ||
        stableJson(condition) === stableJson({ source_system: 'DEMO', import_type: 'PRODUCT_SKU' }),
    );
  }
  safeSubjectSummary(ctx: ApprovalAdapterContext): Promise<JsonValue> {
    const b = ctx.subject.data as Batch;
    return Promise.resolve({
      batch_id: b.id,
      status: b.status,
      version_no: b.version_no,
      source_system: 'DEMO',
      total: b.summary_json.total ?? 0,
      error: b.summary_json.error ?? 0,
    });
  }
  renderSafeProposedChange(ctx: ApprovalAdapterContext, raw: JsonValue): Promise<JsonValue> {
    const p = proposalSchema.parse(raw);
    return Promise.resolve({
      batch_id: ctx.subjectId,
      file_sha256: p.snapshot.file_sha256,
      mapping_version: 1,
      total: (ctx.subject.data as Batch).summary_json.total ?? 0,
    });
  }
  async acquireSubjectLock(ctx: ApprovalAdapterContext) {
    await sql`SELECT id FROM migration_batches WHERE company_id=${ctx.actor.companyId} AND id=${ctx.subjectId} FOR UPDATE`.execute(
      ctx.transaction,
    );
  }
  async activateApprovedProposal(
    ctx: ApprovalAdapterContext,
    raw: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(ctx, raw, version);
    const b = ctx.subject.data as Batch;
    if (ctx.actor.userId === b.created_by && !ctx.ownerDirect)
      throw new AppError(403, 'FORBIDDEN', 'Checker independen diperlukan');
    const request = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_requests WHERE company_id=${ctx.actor.companyId} AND subject_type='migration_batch' AND subject_id=${b.id} AND subject_version_no=${b.version_no} AND proposed_payload_json=${JSON.stringify(raw)}::jsonb AND status IN('PENDING','IN_REVIEW')`.execute(
        ctx.transaction,
      )
    ).rows[0];
    if (!request) throw new AppError(409, 'STATE_CONFLICT', 'Bukti pengajuan tidak cocok');
    await sql`UPDATE migration_batches SET status='APPROVED',approval_request_id=${request.id},approved_by=${ctx.actor.userId},approved_at=now(),approved_snapshot_json=${JSON.stringify(raw)}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${ctx.actor.userId} WHERE id=${b.id}`.execute(
      ctx.transaction,
    );
    const after = { ...b, status: 'APPROVED', version_no: b.version_no + 1 };
    return {
      subject: { ...ctx.subject, versionNo: after.version_no, data: after },
      safeResult: { batch_id: b.id, status: 'APPROVED', version_no: after.version_no },
      audit: {
        action: 'migration.batch.approved',
        before: { status: b.status },
        after: { status: 'APPROVED' },
      },
      event: {
        aggregateType: 'migration_batch',
        aggregateId: b.id,
        eventType: 'migration.batch.approved',
        payload: { status: 'APPROVED', approval_request_id: request.id },
      },
    };
  }
}
