import { Injectable, type OnModuleInit } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { JsonValue } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
  type ApprovalSubjectActivationResult,
  type ApprovalSubjectAdapter,
} from '../approvals/approval-subject-adapter.js';
import {
  TEMPLATE_ACTION,
  TEMPLATE_SUBJECT,
  TemplateImportService,
  stableJson as stable,
  type TemplateBatch,
} from './template-import.service.js';

// IMP-01: F0-B subject for a template import batch. The maker validates; an independent Pemeriksa
// (migration.approve) approves the exact snapshot; activation only marks the batch APPROVED.
const LABEL: Record<string, string> = {
  CUSTOMER: 'pelanggan',
  PRODUCT: 'barang',
  OPENING_STOCK: 'stok awal',
  OPENING_DEPOSIT: 'deposit awal',
  OPENING_RECEIVABLE: 'piutang awal',
  SUPPLIER: 'pemasok',
  OPENING_PAYABLE: 'utang awal',
};
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const proposal = z
  .object({
    snapshot_id: z.string().uuid(),
    maker_user_id: z.string().uuid(),
    snapshot: z
      .object({
        file_id: z.string().uuid(),
        file_sha256: hash,
        mapping_id: z.string().uuid(),
        mapping_version: z.literal(1),
        rows_sha256: hash,
        dependencies_sha256: hash,
      })
      .strict(),
  })
  .strict();

@Injectable()
export class TemplateImportApprovalAdapter implements ApprovalSubjectAdapter, OnModuleInit {
  readonly subjectType = TEMPLATE_SUBJECT;
  readonly module = 'migration';
  readonly supportedActionCodes = [TEMPLATE_ACTION];
  readonly requiresSubjectVersion = true;
  readonly requiresIndependentChecker = true;
  readonly domainCancellationPermission = 'migration.manage';
  constructor(
    readonly registry: ApprovalSubjectAdapterRegistry,
    readonly service: TemplateImportService,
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
    const row = (
      await sql<{
        id: string;
      }>`SELECT id FROM migration_batches WHERE company_id=${input.actor.companyId}
        AND id=${input.subjectId}::uuid AND source_system='TEMPLATE'`.execute(trx)
    ).rows[0];
    if (!row) return null;
    const b = await this.service.batch(trx, input.actor.companyId, row.id);
    return {
      companyId: b.company_id,
      versionNo: b.version_no,
      scope: { scopeType: 'COMPANY' as const, scopeId: b.company_id },
      data: b,
    };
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
    const p = proposal.parse(raw),
      b = ctx.subject.data as TemplateBatch;
    if (p.maker_user_id !== b.created_by)
      throw new AppError(409, 'STATE_CONFLICT', 'Pembuat batch tidak cocok');
    return Promise.resolve(p);
  }
  async validateProposal(ctx: ApprovalAdapterContext, raw: JsonValue, version: number) {
    if (version !== 1) throw new AppError(409, 'STATE_CONFLICT', 'Versi proposal belum didukung');
    const p = proposal.parse(raw),
      b = ctx.subject.data as TemplateBatch;
    await this.service.authorize(
      ctx.transaction,
      ctx.actor,
      ctx.actor.userId === b.created_by ? 'migration.validate' : 'migration.approve',
    );
    if (b.status !== 'NEEDS_REVIEW' || p.maker_user_id !== b.created_by)
      throw new AppError(409, 'STATE_CONFLICT', 'Batch tidak menunggu Pemeriksa');
    const rows = await this.service.rows(ctx.transaction, b);
    await this.service.check(ctx.transaction, b, rows);
    if (!rows.length || rows.some((r) => r.validation_status !== 'VALID'))
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Ada baris yang tidak lagi valid; periksa ulang batch',
      );
    const current = await this.service.snapshot(ctx.transaction, b, rows);
    if (stable(current) !== stable(p.snapshot))
      throw new AppError(409, 'STATE_CONFLICT', 'File atau data berubah sejak diajukan');
  }
  matchesPolicyCondition(_ctx: ApprovalAdapterContext, _raw: JsonValue, condition: JsonValue) {
    return Promise.resolve(
      JSON.stringify(condition) === '{}' || JSON.stringify(condition) === '{"always":true}',
    );
  }
  safeSubjectSummary(ctx: ApprovalAdapterContext): Promise<JsonValue> {
    const b = ctx.subject.data as TemplateBatch;
    const count = (k: string) => Number(b.summary_json[k] ?? 0);
    return Promise.resolve({
      ringkasan: `Impor data lama: ${LABEL[b.import_type] ?? b.import_type}, ${count('total')} baris (${count('create')} baru, ${count('replay')} sudah pernah masuk).`,
      batch_id: b.id,
      status: b.status,
      version_no: b.version_no,
      total: b.summary_json.total ?? 0,
      error: b.summary_json.error ?? 0,
    });
  }
  renderSafeProposedChange(ctx: ApprovalAdapterContext, raw: JsonValue): Promise<JsonValue> {
    const p = proposal.parse(raw),
      b = ctx.subject.data as TemplateBatch;
    return Promise.resolve({
      jenis: LABEL[b.import_type] ?? b.import_type,
      baris: b.summary_json.total ?? 0,
      baru: b.summary_json.create ?? 0,
      sidik_file: p.snapshot.file_sha256.slice(0, 12),
      jika_disetujui: 'Data dari file ini boleh disimpan ke aplikasi oleh pengunggah atau Pemilik.',
    });
  }
  async acquireSubjectLock(ctx: ApprovalAdapterContext) {
    await sql`SELECT id FROM migration_batches WHERE company_id=${ctx.actor.companyId} AND id=${ctx.subjectId}::uuid
      FOR UPDATE`.execute(ctx.transaction);
  }
  async activateApprovedProposal(
    ctx: ApprovalAdapterContext,
    raw: JsonValue,
    version: number,
  ): Promise<ApprovalSubjectActivationResult> {
    await this.validateProposal(ctx, raw, version);
    const b = ctx.subject.data as TemplateBatch;
    if (ctx.actor.userId === b.created_by && !ctx.ownerDirect)
      throw new AppError(403, 'FORBIDDEN', 'Pemeriksa harus orang lain');
    const request = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_requests WHERE company_id=${ctx.actor.companyId}
        AND subject_type=${TEMPLATE_SUBJECT} AND subject_id=${b.id}::uuid AND subject_version_no=${b.version_no}
        AND proposed_payload_json=${JSON.stringify(raw)}::jsonb AND status IN('PENDING','IN_REVIEW')`.execute(
        ctx.transaction,
      )
    ).rows[0];
    if (!request) throw new AppError(409, 'STATE_CONFLICT', 'Bukti pengajuan tidak cocok');
    await sql`UPDATE migration_batches SET status='APPROVED',approval_request_id=${request.id}::uuid,
        approved_by=${ctx.actor.userId},approved_at=now(),approved_snapshot_json=${JSON.stringify(raw)}::jsonb,
        version_no=version_no+1,updated_at=now(),updated_by=${ctx.actor.userId}
      WHERE company_id=${ctx.actor.companyId} AND id=${b.id}::uuid`.execute(ctx.transaction);
    const after = { ...b, status: 'APPROVED', version_no: b.version_no + 1 };
    return {
      subject: { ...ctx.subject, versionNo: after.version_no, data: after },
      safeResult: { batch_id: b.id, status: 'APPROVED', version_no: after.version_no },
      audit: {
        action: 'migration.template.approved',
        before: { status: b.status },
        after: { status: 'APPROVED' },
      },
      event: {
        aggregateType: 'migration_batch',
        aggregateId: b.id,
        eventType: 'migration.template.approved',
        payload: { status: 'APPROVED', approval_request_id: request.id },
      },
    };
  }
}
