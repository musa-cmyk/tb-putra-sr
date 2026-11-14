import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { InventoryReconciliationService } from './reconciliation.service.js';
import type { ReportDefinition } from '../files-reporting/report-registry.js';
import {
  checkedResult,
  digest,
  privateCsv,
  REPORT_CODE,
  stable,
} from './reconciliation.schemas.js';
import {
  PrivateReconciliationReportFiles,
  reportFileBinding,
  reportStorageKey,
  verifyReportFile,
  type ReportFileBinding,
  type ReportCapabilityContext,
} from './reconciliation-report.files.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
export const reconciliationReportCommand = z
  .object({
    report_code: z.literal(REPORT_CODE),
    format: z.literal('CSV'),
    parameters_json: z.object({ definition_version: z.literal(1), run_id: uuid }).strict(),
  })
  .strict();
const sourceSchema = z
  .object({
    definition_version: z.literal(1),
    snapshot: z.unknown(),
    context_hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
interface Job {
  id: string;
  company_id: string;
  report_code: string;
  requested_by: string;
  request_session_id: string;
  request_security_epoch: number;
  parameters_json: unknown;
  source_snapshot_json: unknown;
  as_of_at: Date;
  format: string;
  status: string;
  version_no: number;
  output_attachment_id: string | null;
  row_count: string | null;
  completed_at: Date | null;
}
interface Attachment {
  id: string;
  company_id: string;
  owning_type: string;
  owning_id: string;
  classification: string;
  deleted_at: Date | null;
  uploaded_by: string;
  storage_key: string;
  file_name: string;
  mime_type: string;
  sha256: string;
  byte_size: string;
  accepted_evidence_json: unknown;
}
const classification = 'RECONCILIATION_PRIVATE';

// Explicit handler for canonical report_jobs and attachments; no controllers,
// hooks, polling, worker activation, real store or automatic retry.
@Injectable()
export class InventoryReconciliationReports {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly core: InventoryReconciliationService,
    readonly files: PrivateReconciliationReportFiles,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
    readonly idempotency: IdempotencyService,
  ) {}
  private enabled() {
    this.core.runtime.assertEnabled();
    if (!this.files.configured())
      throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Laporan privat belum dikonfigurasi');
  }
  private async clock(trx: Trx) {
    const row = (await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx)).rows[0];
    if (!row || !(row.now instanceof Date) || !Number.isFinite(row.now.getTime()))
      throw new AppError(409, 'SOURCE_INCOMPLETE', 'Waktu laporan belum tersedia');
    return row.now;
  }
  private async job(
    trx: Trx,
    actor: ActorContext,
    rawId: string,
    permissions: readonly string[],
    lock = false,
  ) {
    this.enabled();
    const id = uuid.parse(rawId);
    const row = (
      await sql<Job>`SELECT * FROM report_jobs WHERE id=${id}::uuid AND company_id=${actor.companyId}::uuid AND requested_by=${actor.userId}::uuid AND report_code=${REPORT_CODE} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia');
    const command = reconciliationReportCommand.parse({
      report_code: row.report_code,
      format: row.format,
      parameters_json: row.parameters_json,
    });
    const source = sourceSchema.parse(row.source_snapshot_json),
      snapshot = checkedResult(source.snapshot);
    const current = await this.core.reportSource(
      trx,
      actor,
      command.parameters_json.run_id,
      permissions,
    );
    if (
      snapshot.run_id !== command.parameters_json.run_id ||
      snapshot.company_id !== actor.companyId ||
      stable(snapshot) !== stable(current.snapshot) ||
      source.context_hash !== current.contextHash ||
      row.as_of_at.toISOString() !== snapshot.captured_at ||
      !uuid.safeParse(row.request_session_id).success ||
      !Number.isSafeInteger(row.request_security_epoch) ||
      row.request_security_epoch < 0
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Binding capture laporan berubah');
    return { row, snapshot, source };
  }
  private async event(
    trx: Trx,
    actor: ActorContext,
    id: string,
    action: string,
    after: Record<string, string | number>,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      requestId: actor.requestId,
      action,
      entityType: 'report_job',
      entityId: id,
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      requestId: actor.requestId,
      aggregateType: 'report_job',
      aggregateId: id,
      eventType: action,
      payload: { report_job_id: id, report_code: REPORT_CODE },
    });
  }
  private receipt(row: Pick<Job, 'id' | 'as_of_at'>) {
    return {
      id: row.id,
      report_code: REPORT_CODE,
      format: 'CSV' as const,
      status: 'QUEUED' as const,
      version_no: 1,
      as_of_at: row.as_of_at.toISOString(),
      output_attachment_id: null,
      output_available: false,
    };
  }
  async request(actor: ActorContext, key: string, raw: unknown) {
    this.enabled();
    const command = reconciliationReportCommand.parse(raw);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const current = await this.core.reportSource(trx, actor, command.parameters_json.run_id, [
          'report.generate',
          'report.read',
        ]);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'report.job.request',
          key,
          requestHash: this.idempotency.requestHash({ ...command, requested_by: actor.userId }),
        });
        if (claim.replay) {
          if (!claim.resourceId)
            throw new AppError(409, 'STATE_CONFLICT', 'Receipt laporan belum tersedia');
          const saved = await this.job(trx, actor, claim.resourceId, [
            'report.generate',
            'report.read',
          ]);
          if (stable(saved.row.parameters_json) !== stable(command.parameters_json))
            throw new AppError(409, 'STATE_CONFLICT', 'Intent laporan berubah');
          return this.receipt(saved.row);
        }
        const id = randomUUID(),
          source = {
            definition_version: 1,
            snapshot: current.snapshot,
            context_hash: current.contextHash,
          };
        await sql`INSERT INTO report_jobs(id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,created_by,request_session_id,request_security_epoch,source_snapshot_json) VALUES(${id},${actor.companyId},${REPORT_CODE},${actor.userId},${JSON.stringify(command.parameters_json)}::jsonb,${current.snapshot.captured_at}::timestamptz,'CSV','QUEUED',${actor.userId},${actor.sessionId},${actor.securityEpoch},${JSON.stringify(source)}::jsonb)`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'report.job.requested', {
          run_id: current.snapshot.run_id,
          source_hash: current.snapshot.source_hash,
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 202,
          responseJson: { id, status: 'QUEUED' },
          resourceType: 'report_job',
          resourceId: id,
        });
        return this.receipt({ id, as_of_at: new Date(current.snapshot.captured_at) });
      });
  }
  async process(actor: ActorContext, id: string) {
    this.enabled();
    let claimed = false;
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          const j = await this.job(trx, actor, id, ['report.generate', 'report.read'], true);
          if (
            j.row.request_session_id !== actor.sessionId ||
            j.row.request_security_epoch !== actor.securityEpoch
          )
            throw new AppError(
              401,
              'AUTHENTICATION_REQUIRED',
              'Sesi worker tidak cocok dengan permintaan',
            );
          if (j.row.status === 'COMPLETED') {
            await this.attachment(trx, actor, j);
            return { id: j.row.id, status: 'COMPLETED' as const };
          }
          if (j.row.status !== 'QUEUED')
            throw new AppError(409, 'STATE_CONFLICT', 'Laporan tidak dapat diproses');
          claimed = true;
          await sql`UPDATE report_jobs SET status='RUNNING',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${j.row.id} AND company_id=${actor.companyId}`.execute(
            trx,
          );
          const generatedAt = (await this.clock(trx)).toISOString(),
            bytes = privateCsv(j.snapshot, generatedAt);
          const binding: ReportFileBinding = reportFileBinding.parse({
            definition_version: 1,
            report_code: REPORT_CODE,
            run_id: j.snapshot.run_id,
            job_id: j.row.id,
            attachment_id: randomUUID(),
            company_id: actor.companyId,
            branch_id: j.snapshot.branch_id,
            warehouse_id: j.snapshot.warehouse_id,
            requested_by: actor.userId,
            request_session_id: actor.sessionId,
            request_security_epoch: actor.securityEpoch,
            source_hash: j.snapshot.source_hash,
            sha256: digest(bytes),
            byte_size: bytes.byteLength,
            media_type: 'text/csv',
            generated_at: generatedAt,
          });
          await this.files.stage(binding, Buffer.from(bytes));
          const raw = await this.files.readAndVerify(binding),
            actual = { ...raw, bytes: Buffer.from(raw.bytes) };
          verifyReportFile(actual, binding, bytes, await this.clock(trx));
          await this.job(trx, actor, id, ['report.generate', 'report.read']);
          // Persisted binding is provenance, NEVER a saved scanner ALLOW. Every
          // later metadata/instruction/content access verifies fresh actual evidence.
          await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by,owning_type,owning_id,accepted_evidence_json) VALUES(${binding.attachment_id},${actor.companyId},${reportStorageKey(binding)},${'inventory-reconciliation-' + j.row.id + '.csv'},'text/csv',${String(binding.byte_size)},${binding.sha256},${classification},${actor.userId},now(),${actor.userId},'report_job',${j.row.id},${JSON.stringify(binding)}::jsonb)`.execute(
            trx,
          );
          await sql`UPDATE report_jobs SET status='COMPLETED',output_attachment_id=${binding.attachment_id},row_count=${String(j.snapshot.row_count)},completed_at=clock_timestamp(),version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${j.row.id} AND company_id=${actor.companyId}`.execute(
            trx,
          );
          await this.event(trx, actor, id, 'report.job.completed', {
            run_id: binding.run_id,
            source_hash: binding.source_hash,
            sha256: binding.sha256,
            byte_size: binding.byte_size,
          });
          return { id: j.row.id, status: 'COMPLETED' as const };
        });
    } catch (error) {
      if (claimed) {
        // The original transaction rolled back. A completion whose commit result
        // is uncertain is NOT overwritten: only the still-QUEUED row may fail.
        await this.db
          .transaction()
          .execute(async (trx) => {
            const row = (
              await sql<Job>`SELECT * FROM report_jobs WHERE id=${id}::uuid AND company_id=${actor.companyId}::uuid AND requested_by=${actor.userId}::uuid AND report_code=${REPORT_CODE} FOR UPDATE`.execute(
                trx,
              )
            ).rows[0];
            if (row?.status === 'QUEUED') {
              await sql`UPDATE report_jobs SET status='FAILED',completed_at=clock_timestamp(),error_message='REPORT_EVIDENCE_UNAVAILABLE',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id} AND company_id=${actor.companyId}`.execute(
                trx,
              );
              await this.event(trx, actor, id, 'report.job.failed', {
                failure_code: 'REPORT_EVIDENCE_UNAVAILABLE',
              });
            }
          })
          .catch(() => undefined); // Failure recording cannot release an output.
      }
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'REPORT_FAILED', 'Laporan belum dapat diselesaikan');
    }
  }
  private async attachment(
    trx: Trx,
    actor: ActorContext,
    j: Awaited<ReturnType<InventoryReconciliationReports['job']>>,
  ) {
    if (
      j.row.status !== 'COMPLETED' ||
      !j.row.output_attachment_id ||
      j.row.row_count !== String(j.snapshot.row_count)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Output belum selesai');
    const file = (
      await sql<Attachment>`SELECT * FROM attachments WHERE id=${j.row.output_attachment_id}::uuid AND company_id=${actor.companyId}::uuid AND owning_type='report_job' AND owning_id=${j.row.id}::uuid AND classification=${classification} AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows[0];
    if (!file) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'File tidak tersedia');
    const b = reportFileBinding.parse(file.accepted_evidence_json),
      bytes = privateCsv(j.snapshot, b.generated_at);
    if (
      b.job_id !== j.row.id ||
      b.attachment_id !== file.id ||
      b.company_id !== actor.companyId ||
      b.run_id !== j.snapshot.run_id ||
      b.branch_id !== j.snapshot.branch_id ||
      b.warehouse_id !== j.snapshot.warehouse_id ||
      b.requested_by !== j.row.requested_by ||
      b.request_session_id !== j.row.request_session_id ||
      b.request_security_epoch !== j.row.request_security_epoch ||
      b.source_hash !== j.snapshot.source_hash ||
      b.sha256 !== digest(bytes) ||
      b.byte_size !== bytes.byteLength ||
      Date.parse(b.generated_at) < Date.parse(j.snapshot.captured_at) ||
      !j.row.completed_at ||
      Date.parse(b.generated_at) > j.row.completed_at.getTime() ||
      file.storage_key !== reportStorageKey(b) ||
      file.file_name !== 'inventory-reconciliation-' + j.row.id + '.csv' ||
      file.mime_type !== b.media_type ||
      file.sha256 !== b.sha256 ||
      file.byte_size !== String(b.byte_size) ||
      file.uploaded_by !== b.requested_by
    )
      throw new AppError(409, 'FILE_EVIDENCE_INVALID', 'Parent file laporan tidak cocok');
    return { file, binding: b, bytes };
  }
  private async output(
    actor: ActorContext,
    attachmentId: string,
    mode: 'read' | 'instruction' | 'download',
    capability?: { until: number; signature: string },
  ) {
    try {
      return await this.privateOutput(actor, attachmentId, mode, capability);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'EXPORT_FAILED', 'Bukti output belum dapat dilepas');
    }
  }
  private async privateOutput(
    actor: ActorContext,
    attachmentId: string,
    mode: 'read' | 'instruction' | 'download',
    capability?: { until: number; signature: string },
  ) {
    this.enabled();
    const permissions = ['report.read', 'attachment.read'];
    const load = async (trx: Trx) => {
      const parent = (
        await sql<{
          owning_id: string;
        }>`SELECT a.owning_id FROM attachments a JOIN report_jobs j ON j.company_id=a.company_id AND j.id=a.owning_id AND j.output_attachment_id=a.id WHERE a.id=${uuid.parse(attachmentId)}::uuid AND a.company_id=${actor.companyId}::uuid AND a.owning_type='report_job' AND j.report_code=${REPORT_CODE} AND a.deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0];
      if (!parent) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'File tidak tersedia');
      const job = await this.job(trx, actor, parent.owning_id, permissions),
        output = await this.attachment(trx, actor, job),
        now = await this.clock(trx);
      const context: ReportCapabilityContext = {
        binding: output.binding,
        actor_id: actor.userId,
        session_id: actor.sessionId,
        security_epoch: actor.securityEpoch,
      };
      if (mode === 'download') {
        if (
          !capability ||
          !Number.isSafeInteger(capability.until) ||
          capability.until <= now.getTime() ||
          capability.until > now.getTime() + 300000 ||
          !/^[a-f0-9]{64}$/.test(capability.signature)
        )
          throw new AppError(403, 'FORBIDDEN', 'Instruksi file tidak lagi sah');
        this.files.verify(context, capability.until, capability.signature, now.getTime());
      }
      return { ...output, job, context, now };
    };
    const first = await this.db.transaction().setIsolationLevel('repeatable read').execute(load);
    const raw = await this.files.readAndVerify(first.binding),
      actual = { ...raw, bytes: Buffer.from(raw.bytes) };
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const latest = await load(trx);
        if (stable(first.binding) !== stable(latest.binding))
          throw new AppError(409, 'STATE_CONFLICT', 'Binding output berubah');
        verifyReportFile(actual, latest.binding, latest.bytes, latest.now);
        const cap =
          mode === 'instruction' ? this.files.issue(latest.context, latest.now.getTime()) : null;
        if (
          cap &&
          (!Number.isSafeInteger(cap.until) ||
            cap.until <= latest.now.getTime() ||
            cap.until > latest.now.getTime() + 300000 ||
            !/^[a-f0-9]{64}$/.test(cap.signature))
        )
          throw new AppError(409, 'FILE_EVIDENCE_INVALID', 'Capability laporan tidak sah');
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          requestId: actor.requestId,
          action: mode === 'download' ? 'report.output.downloaded' : 'report.output.checked',
          entityType: 'report_job',
          entityId: latest.job.row.id,
          after: {
            attachment_id: latest.binding.attachment_id,
            sha256: latest.binding.sha256,
            byte_size: latest.binding.byte_size,
          },
        });
        return {
          bytes: Buffer.from(actual.bytes),
          mime: 'text/csv' as const,
          cap,
          job: latest.job.row,
          generatedAt: latest.binding.generated_at,
        };
      }); // Actual commit, including audit, precedes ALL metadata/capability/bytes.
  }
  async read(actor: ActorContext, id: string) {
    const j = await this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute((trx) => this.job(trx, actor, id, ['report.read']));
    if (j.row.status !== 'COMPLETED')
      return { ...this.receipt(j.row), status: j.row.status, version_no: j.row.version_no };
    const verified = await this.output(actor, j.row.output_attachment_id!, 'read');
    return {
      ...this.receipt(verified.job),
      status: 'COMPLETED',
      version_no: verified.job.version_no,
      row_count: verified.job.row_count,
      output_attachment_id: verified.job.output_attachment_id,
      output_available: true,
      generated_at: verified.generatedAt,
    };
  }
  async downloadInstruction(actor: ActorContext, id: string) {
    const out = await this.output(actor, id, 'instruction');
    if (!out.cap) throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Capability belum tersedia');
    return {
      id,
      expires_at: new Date(out.cap.until).toISOString(),
      download_url: `/api/v1/attachments/${id}/content?until=${out.cap.until}&signature=${out.cap.signature}`,
    };
  }
  async download(actor: ActorContext, id: string, until: number, signature: string) {
    const out = await this.output(actor, id, 'download', { until, signature });
    return { bytes: out.bytes, mime: out.mime };
  }
  async ownsJob(actor: ActorContext, id: string) {
    try {
      this.enabled();
    } catch {
      return false;
    }
    return (
      (
        await sql`SELECT id FROM report_jobs WHERE id=${uuid.parse(id)}::uuid AND company_id=${actor.companyId}::uuid AND report_code=${REPORT_CODE}`.execute(
          this.db,
        )
      ).rows.length > 0
    );
  }
  async ownsAttachment(actor: ActorContext, id: string) {
    try {
      this.enabled();
    } catch {
      return false;
    }
    return (
      (
        await sql`SELECT a.owning_id FROM attachments a JOIN report_jobs j ON j.company_id=a.company_id AND j.id=a.owning_id AND j.output_attachment_id=a.id WHERE a.id=${uuid.parse(id)}::uuid AND a.company_id=${actor.companyId}::uuid AND a.owning_type='report_job' AND j.report_code=${REPORT_CODE} AND a.deleted_at IS NULL`.execute(
          this.db,
        )
      ).rows.length > 0
    );
  }
}

// The exact composition factory is independently testable without importing the
// Auth/controllers dependency graph or constructing a Nest application.
export function reconciliationReportDefinition(
  service: InventoryReconciliationService,
  files: PrivateReconciliationReportFiles,
): ReportDefinition {
  const definition = service.definition();
  return {
    ...definition,
    configured: async (...args: Parameters<typeof definition.configured>) =>
      files.configured() && (await definition.configured(...args)),
  };
}
