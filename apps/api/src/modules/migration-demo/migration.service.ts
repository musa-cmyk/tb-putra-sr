import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { ApprovalActionService } from '../approvals/approval-action.service.js';
import {
  ProductSkuService,
  type ProductInput,
  type SkuInput,
} from '../reference-master/product-sku.service.js';
import { DemoFilesRuntime } from './demo-files.runtime.js';
import {
  DEMO_PROFILE,
  DEMO_REPORT,
  digest,
  parseScannedSource,
  csvCell,
  stableJson,
  sourceText,
} from './migration.schemas.js';
type Trx = Transaction<DatabaseSchema>;
export interface Batch {
  id: string;
  company_id: string;
  status: string;
  version_no: number;
  created_by: string;
  file_id: string | null;
  mapping_id: string | null;
  approval_request_id: string | null;
  summary_json: Record<string, JsonValue>;
  worker_context_json: ActorContext | null;
  approved_snapshot_json: Record<string, JsonValue> | null;
}
interface FileRow {
  id: string;
  company_id: string;
  migration_batch_id: string;
  attachment_id: string | null;
  original_name: string;
  media_type: 'application/json';
  sha256: string;
  byte_size: string;
  storage_key: string;
  scan_status: string;
  created_by: string;
  scan_evidence_json: JsonValue | null;
}
export interface StagedRow {
  id: string;
  row_ref: string;
  entity_type: 'product' | 'sku';
  source_record_id: string;
  source_hash: string;
  raw_json: Record<string, JsonValue>;
  normalized_json: Record<string, JsonValue>;
  validation_status: string;
  issues_json: string[];
  target_table: 'products' | 'product_skus' | null;
  target_id: string | null;
}
const closed = new Set([
  'COMMITTING',
  'COMMITTED',
  'RECONCILING',
  'RECONCILED',
  'CANCELLED',
  'SUPERSEDED',
]);
const json = (value: unknown) => JSON.stringify(value);

@Injectable()
export class MigrationDemoService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
    readonly idempotency: IdempotencyService,
    readonly requests: ApprovalRequestService,
    readonly actions: ApprovalActionService,
    readonly master: ProductSkuService,
    readonly files: DemoFilesRuntime,
  ) {}
  onModuleInit() {
    if (this.files.enabled)
      setTimeout(() => {
        void this.resume().catch(() => undefined);
      }, 50).unref();
  }
  private async resume() {
    const pending = (
      await sql<{
        id: string;
        worker_context_json: ActorContext;
      }>`SELECT id,worker_context_json FROM migration_batches WHERE status='VALIDATING' ORDER BY created_at LIMIT 1`.execute(
        this.db,
      )
    ).rows;
    for (const row of pending)
      if (row.worker_context_json) await this.runValidation(row.worker_context_json, row.id);
    const reports = (
      await sql<{
        id: string;
      }>`SELECT id FROM report_jobs WHERE report_code=${DEMO_REPORT} AND status IN('QUEUED','RUNNING') ORDER BY created_at LIMIT 1`.execute(
        this.db,
      )
    ).rows;
    for (const report of reports) await this.runReport(report.id);
  }
  async authorize(trx: Trx, actor: ActorContext, permission: string) {
    this.files.assertEnabled();
    const identity =
      await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch}
      AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp() FOR SHARE OF u,s`.execute(
        trx,
      );
    if (!identity.rows[0])
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi tidak lagi sah');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin migrasi diperlukan');
    const scopes = await this.access.scopes(actor, trx);
    if (
      !scopes.some(
        (s) =>
          s.scope_type === 'COMPANY' &&
          s.scope_id.toLowerCase() === actor.companyId.toLowerCase() &&
          s.effect === 'ALLOW',
      ) ||
      scopes.some((s) => s.effect === 'DENY')
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Migrasi memerlukan cakupan perusahaan yang sah');
  }
  async batch(trx: Trx, actor: ActorContext, id: string, lock = false): Promise<Batch> {
    const b = (
      await sql<Batch>`SELECT b.*,COALESCE(b.approval_request_id,(SELECT r.id FROM approval_requests r WHERE r.company_id=b.company_id AND r.subject_type='migration_batch' AND r.subject_id=b.id AND r.subject_version_no=b.version_no ORDER BY r.requested_at DESC LIMIT 1)) approval_request_id FROM migration_batches b WHERE b.company_id=${actor.companyId} AND b.id=${id}::uuid ${lock ? sql`FOR UPDATE OF b` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!b) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Batch tidak tersedia');
    return b;
  }
  view(b: Batch) {
    return {
      id: b.id,
      status: b.status,
      version_no: b.version_no,
      source_system: 'DEMO',
      source_version: '1',
      import_type: 'PRODUCT_SKU',
      created_by: b.created_by,
      file_id: b.file_id,
      mapping_profile: b.mapping_id ? DEMO_PROFILE : null,
      approval_request_id: b.approval_request_id,
      summary: b.summary_json,
    };
  }
  async read(actor: ActorContext, id?: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      if (id) return this.view(await this.batch(trx, actor, id));
      return (
        await sql<Batch>`SELECT * FROM migration_batches WHERE company_id=${actor.companyId} AND source_system='DEMO' ORDER BY created_at DESC,id DESC LIMIT 100`.execute(
          trx,
        )
      ).rows.map((b) => this.view(b));
    });
  }
  async rows(trx: Trx, b: Batch) {
    return (
      await sql<StagedRow>`SELECT * FROM migration_rows WHERE company_id=${b.company_id} AND batch_id=${b.id} AND file_id=${b.file_id} ORDER BY CASE WHEN entity_type='product' THEN 0 ELSE 1 END,row_ref`.execute(
        trx,
      )
    ).rows;
  }
  async preview(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      const b = await this.batch(trx, actor, id);
      const rows = await this.rows(trx, b);
      return {
        ...this.view(b),
        rows: rows.map((r) => ({
          row_ref: r.row_ref,
          entity_type: r.entity_type,
          source_record_id: r.source_record_id,
          normalized: r.normalized_json,
          validation_status: r.validation_status,
          issues: r.issues_json,
          target_id: r.target_id,
        })),
      };
    });
  }
  version(b: Batch, expected: number) {
    if (b.version_no !== expected)
      throw new AppError(409, 'VERSION_CONFLICT', 'Versi batch berubah');
  }
  async pageRows(actor: ActorContext, id: string, size: number, cursor?: string) {
    const preview = await this.preview(actor, id);
    let offset = 0;
    if (cursor) {
      const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
      const parts = decoded.split(':');
      if (
        parts.length !== 3 ||
        parts[0] !== id ||
        !/^\d+$/.test(parts[1]!) ||
        !/^\d+$/.test(parts[2]!)
      )
        throw AppError.validation('cursor', 'INVALID_CURSOR', 'Penanda halaman tidak sah');
      if (Number(parts[1]) !== preview.version_no)
        throw new AppError(409, 'VERSION_CONFLICT', 'Hasil pemeriksaan berubah; muat ulang daftar');
      offset = Number(parts[2]);
      if (offset > 100)
        throw AppError.validation('cursor', 'INVALID_CURSOR', 'Penanda halaman di luar batas');
    }
    const rows = preview.rows.slice(offset, offset + size),
      next = offset + rows.length;
    return {
      rows,
      next_cursor:
        next < preview.rows.length
          ? Buffer.from(`${id}:${preview.version_no}:${next}`).toString('base64url')
          : null,
    };
  }
  private async pending(trx: Trx, b: Batch) {
    if (
      (
        await sql`SELECT id FROM approval_requests WHERE company_id=${b.company_id} AND subject_type='migration_batch' AND subject_id=${b.id} AND status IN('PENDING','IN_REVIEW')`.execute(
          trx,
        )
      ).rows[0]
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Tutup pengajuan review melalui tindakan yang sah sebelum mengganti sumber',
      );
  }
  private async event(
    trx: Trx,
    actor: ActorContext,
    id: string,
    action: string,
    data: Record<string, JsonValue>,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'migration.' + action,
      entityType: 'migration_batch',
      entityId: id,
      requestId: actor.requestId,
      after: data,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'migration_batch',
      aggregateId: id,
      eventType: 'migration.' + action,
      requestId: actor.requestId,
      payload: data,
    });
  }
  private async command<T>(
    actor: ActorContext,
    key: string,
    id: string | null,
    permission: string,
    kind: string,
    input: unknown,
    fn: (trx: Trx, b: Batch | null) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, permission);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'MIG.DEMO.' + kind,
        key,
        requestHash: this.idempotency.requestHash({ id, input }),
      });
      if (claim.replay) {
        if (id) await this.batch(trx, actor, id);
        return claim.responseJson as T;
      }
      const b = id ? await this.batch(trx, actor, id, true) : null;
      const result = await fn(trx, b);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: kind === 'CREATE' ? 201 : kind === 'REPORT' ? 202 : 200,
        responseJson: result as JsonValue,
        resourceType: kind === 'REPORT' ? 'report_job' : 'migration_batch',
        resourceId:
          kind === 'REPORT' ? (result as { id: string }).id : (id ?? (result as { id: string }).id),
      });
      return result;
    });
  }
  async create(actor: ActorContext, key: string, input: unknown) {
    return this.command(actor, key, null, 'migration.manage', 'CREATE', input, async (trx) => {
      const id = randomUUID();
      await sql`INSERT INTO migration_batches(id,company_id,source_system,source_version,import_type,status,created_by) VALUES(${id},${actor.companyId},'DEMO','1','PRODUCT_SKU','DRAFT',${actor.userId})`.execute(
        trx,
      );
      await this.event(trx, actor, id, 'batch.created', { status: 'DRAFT' });
      return this.view(await this.batch(trx, actor, id));
    });
  }
  async file(trx: Trx, actor: ActorContext, id: string, lock = false): Promise<FileRow> {
    const f = (
      await sql<FileRow>`SELECT * FROM migration_files WHERE company_id=${actor.companyId} AND id=${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!f) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'File tidak tersedia');
    return f;
  }
  async presign(
    actor: ActorContext,
    key: string,
    input: {
      parent_id: string;
      expected_version: number;
      file_name: string;
      sha256: string;
      byte_size: number;
    },
  ) {
    const receipt = await this.command(
      actor,
      key,
      input.parent_id,
      'migration.manage',
      'INTAKE',
      input,
      async (trx, b) => {
        await this.authorize(trx, actor, 'attachment.create');
        this.version(b!, input.expected_version);
        if (closed.has(b!.status) || b!.status === 'VALIDATING')
          throw new AppError(409, 'STATE_CONFLICT', 'Batch tidak menerima file');
        await this.pending(trx, b!);
        const id = randomUUID(),
          storage = this.files.key(actor.companyId, id);
        await sql`INSERT INTO migration_files(id,company_id,migration_batch_id,original_name,media_type,sha256,byte_size,storage_key,schema_version,scan_status,created_by)
        VALUES(${id},${actor.companyId},${b!.id},${input.file_name},'application/json',${input.sha256},${input.byte_size},${storage},1,'UPLOADING',${actor.userId})`.execute(
          trx,
        );
        await this.event(trx, actor, b!.id, 'file.intent', {
          file_id: id,
          sha256: input.sha256,
          byte_size: input.byte_size,
        });
        return { id, parent_id: b!.id, sha256: input.sha256, byte_size: input.byte_size };
      },
    );
    const cap = this.files.capability('upload', actor.companyId, receipt.id, actor.userId);
    return {
      ...receipt,
      upload_url: `/api/v1/attachments/${receipt.id}/upload?until=${cap.until}&signature=${cap.signature}`,
      expires_at: new Date(cap.until).toISOString(),
    };
  }
  async upload(actor: ActorContext, id: string, bytes: Buffer, until: number, signature: string) {
    this.files.verifyCapability('upload', actor.companyId, id, actor.userId, until, signature);
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.manage');
      await this.authorize(trx, actor, 'attachment.create');
      const f = await this.file(trx, actor, id, true),
        b = await this.batch(trx, actor, f.migration_batch_id, true);
      if (f.created_by !== actor.userId || closed.has(b.status) || b.status === 'VALIDATING')
        throw new AppError(409, 'STATE_CONFLICT', 'Intake tidak menerima bytes');
      await this.pending(trx, b);
      await this.files.put(f.storage_key, bytes, {
        sha256: f.sha256,
        byte_size: Number(f.byte_size),
      });
      if (f.scan_status === 'UPLOADING') {
        await sql`UPDATE migration_files SET scan_status='QUARANTINED',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await sql`UPDATE migration_batches SET status='FILE_UPLOADED',file_id=${id},mapping_id=NULL,mapping_version=NULL,approval_request_id=NULL,approved_by=NULL,approved_at=NULL,approved_snapshot_json=NULL,summary_json='{}',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${b.id}`.execute(
          trx,
        );
        await this.event(trx, actor, b.id, 'file.quarantined', { file_id: id });
      }
      return { id, scan_status: 'QUARANTINED' };
    });
  }
  async complete(actor: ActorContext, key: string, id: string) {
    const f = await this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'attachment.create');
      await this.authorize(trx, actor, 'migration.manage');
      const row = await this.file(trx, actor, id);
      await this.batch(trx, actor, row.migration_batch_id);
      if (row.created_by !== actor.userId)
        throw new AppError(403, 'FORBIDDEN', 'Pembuat intake diperlukan');
      return row;
    });
    if (!['QUARANTINED', 'CLEAN'].includes(f.scan_status))
      throw new AppError(409, 'STATE_CONFLICT', 'File belum diunggah');
    await this.files.get(f.storage_key, { sha256: f.sha256, byte_size: Number(f.byte_size) });
    let evidence = f.scan_evidence_json;
    if (f.scan_status !== 'CLEAN')
      evidence = (await this.files.scan(
        f.storage_key,
        { sha256: f.sha256, byte_size: Number(f.byte_size) },
        'application/json',
      )) as unknown as JsonValue;
    return this.command(
      actor,
      key,
      f.migration_batch_id,
      'migration.manage',
      'FILE_COMPLETE',
      { file_id: id },
      async (trx, b) => {
        await this.authorize(trx, actor, 'attachment.create');
        const current = await this.file(trx, actor, id, true);
        if (b!.file_id !== id || closed.has(b!.status))
          throw new AppError(409, 'STATE_CONFLICT', 'Sumber aktif berubah');
        if (current.scan_status === 'CLEAN')
          return { id: current.attachment_id, file_id: id, scan_status: 'CLEAN' };
        const attachment = randomUUID();
        await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by,owning_type,owning_id,accepted_evidence_json)
        VALUES(${attachment},${actor.companyId},${current.storage_key},${current.original_name},'application/json',${current.byte_size},${current.sha256},'DEMO_INTERNAL',${actor.userId},now(),${actor.userId},'migration_batch',${b!.id},${json(evidence)}::jsonb)`.execute(
          trx,
        );
        await sql`UPDATE migration_files SET scan_status='CLEAN',attachment_id=${attachment},scan_evidence_json=${json(evidence)}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, b!.id, 'file.accepted', {
          file_id: id,
          attachment_id: attachment,
          sha256: current.sha256,
        });
        return { id: attachment, file_id: id, scan_status: 'CLEAN' };
      },
    );
  }
  async map(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(actor, key, id, 'migration.manage', 'MAP', { expected }, async (trx, b) => {
      this.version(b!, expected);
      if (
        !['FILE_UPLOADED', 'MAPPED', 'VALIDATED', 'NEEDS_REVIEW', 'APPROVED', 'FAILED'].includes(
          b!.status,
        )
      )
        throw new AppError(409, 'STATE_CONFLICT', 'State mapping tidak sah');
      await this.pending(trx, b!);
      const f = await this.file(trx, actor, b!.file_id!);
      if (f.scan_status !== 'CLEAN')
        throw new AppError(409, 'STATE_CONFLICT', 'Scan sah diperlukan sebelum mapping');
      let m = (
        await sql<{
          id: string;
        }>`SELECT id FROM migration_mappings WHERE company_id=${actor.companyId} AND source_system='DEMO' AND source_version='1' AND entity_type='product_sku' AND mapping_version=1 AND active`.execute(
          trx,
        )
      ).rows[0];
      if (!m) {
        const mid = randomUUID();
        await sql`INSERT INTO migration_mappings(id,company_id,source_system,source_version,entity_type,mapping_version,mapping_json,transform_version,created_by) VALUES(${mid},${actor.companyId},'DEMO','1','product_sku',1,${json({ profile: DEMO_PROFILE })}::jsonb,1,${actor.userId}) ON CONFLICT(company_id,source_system,source_version,entity_type,mapping_version) DO NOTHING`.execute(
          trx,
        );
        m = (
          await sql<{
            id: string;
          }>`SELECT id FROM migration_mappings WHERE company_id=${actor.companyId} AND source_system='DEMO' AND entity_type='product_sku' AND mapping_version=1 AND active`.execute(
            trx,
          )
        ).rows[0];
      }
      if (!m) throw new AppError(409, 'STATE_CONFLICT', 'Profile mapping tidak tersedia');
      await sql`UPDATE migration_batches SET status='MAPPED',mapping_id=${m.id},mapping_version=1,approval_request_id=NULL,approved_by=NULL,approved_at=NULL,approved_snapshot_json=NULL,summary_json='{}',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
        trx,
      );
      await this.event(trx, actor, id, 'batch.mapped', { profile: DEMO_PROFILE });
      return this.view(await this.batch(trx, actor, id));
    });
  }
  async validate(actor: ActorContext, key: string, id: string, expected: number) {
    const receipt = await this.command(
      actor,
      key,
      id,
      'migration.validate',
      'VALIDATE',
      { expected },
      async (trx, b) => {
        this.version(b!, expected);
        if (!['MAPPED', 'FAILED'].includes(b!.status) || !b!.mapping_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Mapping yang sah diperlukan');
        await this.pending(trx, b!);
        await sql`UPDATE migration_batches SET status='VALIDATING',worker_context_json=${json(actor)}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'validation.requested', { status: 'VALIDATING' });
        return this.view(await this.batch(trx, actor, id));
      },
    );
    setTimeout(() => {
      void this.runValidation(actor, id).catch(() => undefined);
    }, 0).unref();
    return receipt;
  }
  async runValidation(actor: ActorContext, id: string) {
    try {
      await this.db.transaction().execute(async (trx) => {
        await this.authorize(trx, actor, 'migration.validate');
        const b = await this.batch(trx, actor, id, true);
        if (b.status !== 'VALIDATING') return;
        const f = await this.file(trx, actor, b.file_id!);
        if (f.scan_status !== 'CLEAN' || !f.scan_evidence_json)
          throw new AppError(409, 'STATE_CONFLICT', 'Scan sumber belum sah');
        const data = parseScannedSource(
          await this.files.get(f.storage_key, { sha256: f.sha256, byte_size: Number(f.byte_size) }),
        );
        const existing = await this.rows(trx, b);
        let rows: StagedRow[];
        if (existing.length) {
          rows = existing;
          await this.checkRows(trx, actor, rows, false);
          for (const r of rows)
            await sql`UPDATE migration_rows SET validation_status=${r.validation_status},issues_json=${json(r.issues_json)}::jsonb,target_id=${r.target_id},target_table=${r.target_table},version_no=version_no+1,updated_by=${actor.userId},updated_at=now() WHERE id=${r.id}`.execute(
              trx,
            );
        } else {
          rows = [];
          const identities = new Set<string>();
          for (const [entity, values] of [
            ['product', data.products],
            ['sku', data.skus],
          ] as const)
            for (let i = 0; i < values.length; i++) {
              const raw = values[i]!,
                key = entity + ':' + raw.source_record_id;
              if (identities.has(key))
                throw AppError.validation('file', 'DUPLICATE_SOURCE', 'Identitas sumber berulang');
              identities.add(key);
              const normalized: Record<string, JsonValue> = Object.fromEntries(
                Object.entries(raw).filter(
                  (entry): entry is [string, string | null] => entry[1] !== undefined,
                ),
              );
              if (entity === 'product') {
                normalized.code = sourceText(normalized.code).trim().toUpperCase();
                normalized.name = sourceText(normalized.name)
                  .normalize('NFC')
                  .trim()
                  .replaceAll(/\s+/gu, ' ');
                for (const k of ['alias', 'description'])
                  if (k in normalized)
                    normalized[k] =
                      typeof normalized[k] === 'string'
                        ? String(normalized[k]).normalize('NFC').trim().replaceAll(/\s+/gu, ' ') ||
                          null
                        : normalized[k]!;
              } else normalized.sku = sourceText(normalized.sku).trim().toUpperCase();
              const row: StagedRow = {
                id: randomUUID(),
                row_ref: `/${entity === 'product' ? 'products' : 'skus'}/${i}`,
                entity_type: entity,
                source_record_id: raw.source_record_id,
                source_hash: digest(json(raw)),
                raw_json: raw as Record<string, JsonValue>,
                normalized_json: normalized,
                validation_status: 'VALID',
                issues_json: [],
                target_id: null,
                target_table: null,
              };
              rows.push(row);
            }
          await this.checkRows(trx, actor, rows, false);
          for (const r of rows)
            await sql`INSERT INTO migration_rows(id,company_id,batch_id,file_id,row_ref,entity_type,source_system,source_version,source_record_id,source_hash,mapping_version,transform_version,raw_json,normalized_json,validation_status,issues_json,target_table,target_id,created_by)
            VALUES(${r.id},${actor.companyId},${id},${f.id},${r.row_ref},${r.entity_type},'DEMO','1',${r.source_record_id},${r.source_hash},1,1,${json(r.raw_json)}::jsonb,${json(r.normalized_json)}::jsonb,${r.validation_status},${json(r.issues_json)}::jsonb,${r.target_table},${r.target_id},${actor.userId})`.execute(
              trx,
            );
        }
        const errors = rows.filter((r) => r.validation_status === 'ERROR').length;
        await sql`UPDATE migration_files SET row_count=${rows.length},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${f.id}`.execute(
          trx,
        );
        const snapshot = await this.snapshot(trx, actor, b, rows);
        await sql`UPDATE migration_batches SET status='VALIDATED',summary_json=${json({ total: rows.length, valid: rows.length - errors, error: errors, create: rows.filter((r) => !r.target_id).length, replay: rows.filter((r) => r.target_id).length, snapshot })}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        if (!errors) {
          await sql`UPDATE migration_batches SET status='NEEDS_REVIEW',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
          const current = await this.batch(trx, actor, id);
          await this.requests.createWithinTransaction(
            trx,
            actor,
            'mig-review-' + id + '-' + current.version_no,
            {
              subjectType: 'migration_batch',
              subjectId: id,
              actionCode: 'migration.batch.approve',
              expectedSubjectVersion: current.version_no,
              payloadSchemaVersion: 1,
              proposedPayload: { snapshot_id: randomUUID(), snapshot, maker_user_id: b.created_by },
            },
          );
          // Pending pointer dibaca dari request immutable pada versi subject ini;
          // tidak menambah version setelah F0-B membekukan subject.
        }
        await this.event(trx, actor, id, 'validation.completed', {
          total: rows.length,
          error: errors,
        });
      });
    } catch {
      await this.db
        .transaction()
        .execute(async (trx) => {
          const b = await this.batch(trx, actor, id, true);
          if (b.status === 'VALIDATING')
            await sql`UPDATE migration_batches SET status='FAILED',summary_json=${json({ failed_phase: 'VALIDATION', safe_error: 'Validasi atau kebijakan review belum sah' })}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
              trx,
            );
        })
        .catch(() => undefined);
    }
  }

  async checkRows(trx: Trx, actor: ActorContext, rows: StagedRow[], strict: boolean) {
    const codes = new Set<string>();
    for (const r of rows) {
      if (!strict) {
        r.target_id = null;
        r.target_table = null;
      }
      const n = r.normalized_json,
        issues: string[] = [];
      const code = sourceText(n[r.entity_type === 'product' ? 'code' : 'sku']);
      const unique = r.entity_type + ':' + code;
      if (codes.has(unique)) issues.push('DUPLICATE_CODE');
      codes.add(unique);
      if (r.entity_type === 'product') {
        const refs = (
          await sql<{
            ok: boolean;
          }>`SELECT EXISTS(SELECT 1 FROM categories WHERE company_id=${actor.companyId} AND id=${sourceText(n.category_id)}::uuid AND active AND deleted_at IS NULL) AND (${n.brand_id ?? null}::uuid IS NULL OR EXISTS(SELECT 1 FROM brands WHERE company_id=${actor.companyId} AND id=${n.brand_id ?? null}::uuid AND active AND deleted_at IS NULL)) ok`.execute(
            trx,
          )
        ).rows[0];
        if (!refs?.ok) issues.push('INVALID_REFERENCE');
      } else {
        const p = rows.find(
          (v) => v.entity_type === 'product' && v.source_record_id === n.product_source_record_id,
        );
        if (!p || p.validation_status === 'ERROR') issues.push('INVALID_PRODUCT_SOURCE');
        if (
          !(
            await sql`SELECT id FROM units WHERE company_id=${actor.companyId} AND id=${sourceText(n.base_unit_id)}::uuid AND active AND deleted_at IS NULL`.execute(
              trx,
            )
          ).rows[0]
        )
          issues.push('INVALID_REFERENCE');
      }
      const ext = (
        await sql<{
          target_id: string;
          target_table: string;
          source_hash: string;
        }>`SELECT target_id,target_table,source_hash FROM external_identifiers WHERE company_id=${actor.companyId} AND source_system='DEMO' AND entity_type=${r.entity_type} AND source_record_id=${r.source_record_id} AND active`.execute(
          trx,
        )
      ).rows[0];
      if (ext) {
        if (strict && r.target_id !== ext.target_id) issues.push('APPROVED_TARGET_CHANGED');
        if (
          ext.source_hash !== r.source_hash ||
          ext.target_table !== (r.entity_type === 'product' ? 'products' : 'product_skus')
        )
          issues.push('EXTERNAL_ID_CONFLICT');
        else {
          const target = await this.target(trx, actor.companyId, r.entity_type, ext.target_id);
          if (!target || !this.matches(r, target, rows)) issues.push('TARGET_DRIFT');
          else {
            r.target_id = ext.target_id;
            r.target_table = r.entity_type === 'product' ? 'products' : 'product_skus';
          }
        }
      } else {
        const found =
          r.entity_type === 'product'
            ? (
                await sql`SELECT id FROM products WHERE company_id=${actor.companyId} AND code=${code}`.execute(
                  trx,
                )
              ).rows[0]
            : (
                await sql`SELECT id FROM product_skus WHERE company_id=${actor.companyId} AND sku=${code}`.execute(
                  trx,
                )
              ).rows[0];
        if (found) issues.push('AMBIGUOUS_EXISTING_CODE');
        if (strict && r.target_id) issues.push('EXTERNAL_ID_MISSING');
      }
      if (strict && issues.length)
        throw new AppError(409, 'STATE_CONFLICT', 'Referensi atau identitas sumber berubah');
      if (!strict) {
        r.issues_json = issues;
        r.validation_status = issues.length ? 'ERROR' : 'VALID';
      }
    }
  }
  private async target(
    trx: Trx,
    company: string,
    entity: 'product' | 'sku',
    id: string,
  ): Promise<Record<string, JsonValue> | null> {
    return (
      (entity === 'product'
        ? (
            await sql<
              Record<string, JsonValue>
            >`SELECT id,code,name,alias,category_id,brand_id,description,active,version_no FROM products WHERE company_id=${company} AND id=${id} AND deleted_at IS NULL FOR SHARE`.execute(
              trx,
            )
          ).rows[0]
        : (
            await sql<
              Record<string, JsonValue>
            >`SELECT s.id,s.sku,s.product_id,s.base_unit_id,s.purchase_enabled,s.sales_enabled,s.active,s.version_no,u.conversion_to_base::text conversion_to_base,u.revision_no FROM product_skus s JOIN sku_units u ON u.company_id=s.company_id AND u.sku_id=s.id AND u.unit_id=s.base_unit_id AND u.revision_no=1 WHERE s.company_id=${company} AND s.id=${id} AND s.deleted_at IS NULL AND u.active AND u.effective_to IS NULL FOR SHARE OF s,u`.execute(
              trx,
            )
          ).rows[0]) ?? null
    );
  }
  private matches(r: StagedRow, t: Record<string, JsonValue>, rows: StagedRow[]) {
    const n = r.normalized_json;
    if (t.active !== true) return false;
    if (r.entity_type === 'product')
      return ['code', 'name', 'category_id', 'brand_id', 'alias', 'description'].every(
        (k) => (t[k] ?? null) === (n[k] ?? null),
      );
    const parent = rows.find(
      (p) => p.entity_type === 'product' && p.source_record_id === n.product_source_record_id,
    );
    return (
      t.sku === n.sku &&
      t.base_unit_id === n.base_unit_id &&
      t.product_id === parent?.target_id &&
      t.purchase_enabled === true &&
      t.sales_enabled === true &&
      t.conversion_to_base === '1.00000000' &&
      t.revision_no === 1
    );
  }
  async snapshot(trx: Trx, actor: ActorContext, b: Batch, rows?: StagedRow[]) {
    const values = rows ?? (await this.rows(trx, b));
    const f = await this.file(trx, actor, b.file_id!);
    const refs: Record<string, JsonValue>[] = [];
    for (const r of values) {
      const n = r.normalized_json;
      for (const [table, id] of (r.entity_type === 'product'
        ? [
            ['categories', n.category_id],
            ['brands', n.brand_id],
          ]
        : [['units', n.base_unit_id]]) as [string, JsonValue | undefined][]) {
        if (id) {
          const ref = (
            await sql<
              Record<string, JsonValue>
            >`SELECT id,active,version_no,deleted_at::text AS deleted_at FROM ${sql.table(table)} WHERE company_id=${actor.companyId} AND id=${sourceText(id)}::uuid FOR SHARE`.execute(
              trx,
            )
          ).rows[0];
          refs.push({
            table,
            id,
            ...ref,
            deleted_at: ref?.deleted_at ? sourceText(ref.deleted_at) : null,
          });
        }
      }
      if (r.target_id) {
        const target = await this.target(trx, actor.companyId, r.entity_type, r.target_id);
        refs.push({ target: r.target_id, data: target });
      }
    }
    return {
      file_id: f.id,
      file_sha256: f.sha256,
      mapping_id: b.mapping_id,
      mapping_version: 1,
      transform_version: 1,
      rows_sha256: digest(
        stableJson(
          values
            .map((r) => ({
              row_ref: r.row_ref,
              entity_type: r.entity_type,
              source_record_id: r.source_record_id,
              source_hash: r.source_hash,
              normalized: r.normalized_json,
              target: r.target_id,
            }))
            .sort((a, b) => a.row_ref.localeCompare(b.row_ref)),
        ),
      ),
      dependencies_sha256: digest(
        stableJson(refs.sort((a, b) => stableJson(a).localeCompare(stableJson(b)))),
      ),
    };
  }
  async approve(
    actor: ActorContext,
    key: string,
    id: string,
    expected: number,
    approvalVersion: number,
    comment?: string,
  ) {
    const requestId = await this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.approve');
      await this.batch(trx, actor, id);
      const request = (
        await sql<{
          id: string;
        }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND subject_type='migration_batch' AND subject_id=${id} AND subject_version_no=${expected} ORDER BY requested_at DESC LIMIT 1`.execute(
          trx,
        )
      ).rows[0];
      if (!request) throw new AppError(409, 'STATE_CONFLICT', 'Pengajuan review tidak tersedia');
      return request.id;
    });
    return this.actions.record(
      actor,
      requestId,
      key,
      { action: 'APPROVE', expectedVersion: approvalVersion, ...(comment ? { comment } : {}) },
      {
        subjectType: 'migration_batch',
        subjectId: id,
        expectedVersion: expected,
        permission: 'migration.approve',
      },
    );
  }
  async cancel(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'migration.manage',
      'CANCEL',
      { expected },
      async (trx, b) => {
        this.version(b!, expected);
        if (closed.has(b!.status))
          throw new AppError(409, 'STATE_CONFLICT', 'Batch tidak dapat dibatalkan');
        await this.pending(trx, b!);
        await sql`UPDATE migration_batches SET status='CANCELLED',version_no=version_no+1,updated_by=${actor.userId},updated_at=now() WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'batch.cancelled', { status: 'CANCELLED' });
        return this.view(await this.batch(trx, actor, id));
      },
    );
  }
  async commit(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'migration.commit',
      'COMMIT',
      { expected },
      async (trx, b) => {
        this.version(b!, expected);
        if (b!.status !== 'APPROVED' || !b!.approved_snapshot_json || !b!.approval_request_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Persetujuan batch diperlukan');
        await this.authorize(trx, actor, 'master.product.create');
        await this.authorize(trx, actor, 'master.sku.create');
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + '|DEMO_PRODUCT_SKU'},0))`.execute(
          trx,
        );
        const decision = (
          await sql<{
            proposed_payload_json: Record<string, JsonValue>;
            requested_by: string;
          }>`SELECT proposed_payload_json,requested_by FROM approval_requests WHERE company_id=${actor.companyId} AND id=${b!.approval_request_id} AND subject_type='migration_batch' AND subject_id=${id} AND status='APPROVED'`.execute(
            trx,
          )
        ).rows[0];
        if (!decision || decision.requested_by !== b!.created_by)
          throw new AppError(409, 'STATE_CONFLICT', 'Bukti persetujuan belum sah');
        const rows = await this.rows(trx, b!);
        if (!rows.length || rows.length > 100 || rows.some((r) => r.validation_status !== 'VALID'))
          throw new AppError(409, 'STATE_CONFLICT', 'Staging belum valid');
        const current = await this.snapshot(trx, actor, b!, rows);
        if (stableJson(current) !== stableJson(b!.approved_snapshot_json.snapshot))
          throw new AppError(409, 'STATE_CONFLICT', 'Snapshot sumber atau referensi berubah');
        await this.checkRows(trx, actor, rows, true);
        const f = await this.file(trx, actor, b!.file_id!);
        await this.files.get(f.storage_key, { sha256: f.sha256, byte_size: Number(f.byte_size) });
        await sql`UPDATE migration_batches SET status='COMMITTING',version_no=version_no+1,updated_by=${actor.userId},updated_at=now() WHERE id=${id}`.execute(
          trx,
        );
        let created = 0,
          replayed = 0;
        for (const r of rows) {
          if (r.target_id) {
            replayed++;
            await sql`UPDATE migration_rows SET validation_status='REPLAYED',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${r.id}`.execute(
              trx,
            );
            continue;
          }
          const n = r.normalized_json;
          let target: string;
          if (r.entity_type === 'product') {
            const { source_record_id: ignore, ...input } = n;
            void ignore;
            target = (
              await this.master.createProduct(
                actor,
                'mig-' + digest(id + '|' + r.source_record_id),
                input as unknown as ProductInput,
                trx,
              )
            ).id;
          } else {
            const parent = rows.find(
              (p) =>
                p.entity_type === 'product' && p.source_record_id === n.product_source_record_id,
            );
            if (!parent?.target_id)
              throw new AppError(409, 'STATE_CONFLICT', 'Target produk belum tersedia');
            target = (
              await this.master.createSku(
                actor,
                'mig-' + digest(id + '|' + r.source_record_id),
                parent.target_id,
                {
                  sku: sourceText(n.sku),
                  base_unit_id: sourceText(n.base_unit_id),
                } satisfies SkuInput,
                trx,
              )
            ).id;
          }
          r.target_id = target;
          r.target_table = r.entity_type === 'product' ? 'products' : 'product_skus';
          await sql`INSERT INTO external_identifiers(id,company_id,source_system,source_version,entity_type,source_record_id,source_hash,target_table,target_id,migration_batch_id,created_by) VALUES(${randomUUID()},${actor.companyId},'DEMO','1',${r.entity_type},${r.source_record_id},${r.source_hash},${r.target_table},${target},${id},${actor.userId})`.execute(
            trx,
          );
          await sql`UPDATE migration_rows SET validation_status='COMMITTED',target_id=${target},target_table=${r.target_table},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${r.id}`.execute(
            trx,
          );
          created++;
        }
        await sql`UPDATE migration_batches SET status='COMMITTED',committed_at=now(),summary_json=summary_json||${json({ created, replayed })}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'batch.committed', {
          created,
          replayed,
          total: rows.length,
        });
        return this.view(await this.batch(trx, actor, id));
      },
    );
  }
  async reconcile(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'reconciliation.run',
      'RECONCILE',
      { expected },
      async (trx, b) => {
        this.version(b!, expected);
        if (b!.status !== 'COMMITTED')
          throw new AppError(409, 'STATE_CONFLICT', 'Commit diperlukan sebelum rekonsiliasi');
        await sql`UPDATE migration_batches SET status='RECONCILING',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        const rows = await this.rows(trx, b!),
          differences: string[] = [];
        for (const r of rows) {
          const ext = (
            await sql<{
              target_id: string;
              source_hash: string;
            }>`SELECT target_id,source_hash FROM external_identifiers WHERE company_id=${actor.companyId} AND source_system='DEMO' AND entity_type=${r.entity_type} AND source_record_id=${r.source_record_id} AND active`.execute(
              trx,
            )
          ).rows[0];
          const target = r.target_id
            ? await this.target(trx, actor.companyId, r.entity_type, r.target_id)
            : null;
          if (
            !ext ||
            ext.target_id !== r.target_id ||
            ext.source_hash !== r.source_hash ||
            !target ||
            !this.matches(r, target, rows)
          )
            differences.push(r.row_ref);
        }
        const evidence = {
          result: differences.length ? 'DIFFERENCE' : 'MATCH',
          source_count: rows.length,
          matched_count: rows.length - differences.length,
          differences,
          as_of_at: new Date().toISOString(),
        };
        await sql`UPDATE migration_batches SET status='RECONCILED',reconciliation_json=${json(evidence)}::jsonb,summary_json=summary_json||${json({ reconciliation: evidence })}::jsonb,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'reconciliation.completed', evidence);
        return this.view(await this.batch(trx, actor, id));
      },
    );
  }
  async csv(trx: Trx, b: Batch) {
    const rows = await this.rows(trx, b);
    const body =
      [
        ['row_ref', 'entity_type', 'source_record_id', 'result', 'issues', 'target_id']
          .map(csvCell)
          .join(','),
        ...rows.map((r) =>
          [
            r.row_ref,
            r.entity_type,
            r.source_record_id,
            r.validation_status,
            r.issues_json.join('|'),
            r.target_id,
          ]
            .map(csvCell)
            .join(','),
        ),
      ].join('\r\n') + '\r\n';
    const bytes = Buffer.from(body, 'utf8');
    if (bytes.length > 1_048_576)
      throw new AppError(409, 'STATE_CONFLICT', 'Laporan melampaui batas DEMO');
    return { bytes, rows: rows.length };
  }
  async catalog(actor: ActorContext) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'report.read');
      if (!(await this.access.hasPermission(actor, 'migration.read', trx))) return [];
      return [
        {
          code: DEMO_REPORT,
          definition_version: 1,
          name: 'Hasil validasi dan rekonsiliasi Product/SKU DEMO',
          formats: ['CSV'],
          asynchronous: true,
        },
      ];
    });
  }
  async report(
    actor: ActorContext,
    key: string,
    input: {
      parameters_json: { batch_id: string; expected_version: number; definition_version: 1 };
    },
  ) {
    const p = input.parameters_json;
    const receipt = await this.command(
      actor,
      key,
      p.batch_id,
      'report.generate',
      'REPORT',
      input,
      async (trx, b) => {
        await this.authorize(trx, actor, 'migration.read');
        this.version(b!, p.expected_version);
        if (
          !['VALIDATED', 'NEEDS_REVIEW', 'APPROVED', 'COMMITTED', 'RECONCILED'].includes(b!.status)
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Preview diperlukan sebelum laporan');
        const data = await this.csv(trx, b!),
          id = randomUUID();
        const snapshot = {
          csv_base64: data.bytes.toString('base64'),
          sha256: digest(data.bytes),
          byte_size: data.bytes.length,
          row_count: data.rows,
          definition_version: 1,
        };
        await sql`INSERT INTO report_jobs(id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,created_by,request_session_id,request_security_epoch,source_snapshot_json)
        VALUES(${id},${actor.companyId},${DEMO_REPORT},${actor.userId},${JSON.stringify(p)}::jsonb,clock_timestamp(),'CSV','QUEUED',${actor.userId},${actor.sessionId},${actor.securityEpoch},${json(snapshot)}::jsonb)`.execute(
          trx,
        );
        await this.event(trx, actor, b!.id, 'report.requested', {
          job_id: id,
          definition_version: 1,
          row_count: data.rows,
        });
        return {
          id,
          report_code: DEMO_REPORT,
          status: 'QUEUED',
          version_no: 1,
          output_available: false,
        };
      },
    );
    setTimeout(() => {
      void this.runReport(receipt.id).catch(() => undefined);
    }, 0).unref();
    return receipt;
  }
  async runReport(id: string) {
    try {
      await this.db.transaction().execute(async (trx) => {
        const job = (
          await sql<{
            id: string;
            company_id: string;
            requested_by: string;
            request_session_id: string;
            request_security_epoch: number;
            status: string;
            parameters_json: { batch_id: string };
            source_snapshot_json: {
              csv_base64: string;
              sha256: string;
              byte_size: number;
              row_count: number;
            };
          }>`SELECT * FROM report_jobs WHERE id=${id} AND report_code=${DEMO_REPORT} FOR UPDATE`.execute(
            trx,
          )
        ).rows[0];
        if (!job || !['QUEUED', 'RUNNING'].includes(job.status)) return;
        const actor: ActorContext = {
          userId: job.requested_by,
          companyId: job.company_id,
          sessionId: job.request_session_id,
          securityEpoch: job.request_security_epoch,
          requestId: randomUUID(),
        };
        await this.authorize(trx, actor, 'report.generate');
        await this.authorize(trx, actor, 'migration.read');
        await this.batch(trx, actor, job.parameters_json.batch_id);
        if (job.status === 'QUEUED')
          await sql`UPDATE report_jobs SET status='RUNNING',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
        const snapshot = job.source_snapshot_json,
          bytes = Buffer.from(snapshot.csv_base64, 'base64'),
          storage = this.files.key(actor.companyId, id);
        if (bytes.length !== snapshot.byte_size || digest(bytes) !== snapshot.sha256)
          throw new Error('snapshot');
        await this.files.put(storage, bytes, snapshot);
        const scan = await this.files.scan(storage, snapshot, 'text/csv'),
          attachment = randomUUID();
        await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by,owning_type,owning_id,accepted_evidence_json)
        VALUES(${attachment},${actor.companyId},${storage},'hasil-impor-demo.csv','text/csv',${bytes.length},${snapshot.sha256},'DEMO_INTERNAL',${actor.userId},now(),${actor.userId},'report_job',${id},${json(scan)}::jsonb)`.execute(
          trx,
        );
        await sql`UPDATE report_jobs SET status='COMPLETED',output_attachment_id=${attachment},row_count=${snapshot.row_count},completed_at=now(),version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, job.parameters_json.batch_id, 'report.completed', {
          job_id: id,
          output_attachment_id: attachment,
          row_count: snapshot.row_count,
        });
      });
    } catch (error) {
      const safeError =
        error instanceof AppError
          ? error.code + ': ' + error.message
          : 'Laporan gagal; kode database ' +
            (typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            /^[0-9A-Z]{5}$/.test(String(error.code))
              ? String(error.code)
              : 'INTERNAL');
      await sql`UPDATE report_jobs SET status='FAILED',error_message=${safeError},completed_at=now(),version_no=version_no+1,updated_at=now() WHERE id=${id} AND status IN('QUEUED','RUNNING')`
        .execute(this.db)
        .catch(() => undefined);
    }
  }
  async readReport(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'report.read');
      await this.authorize(trx, actor, 'migration.read');
      const job = (
        await sql<{
          id: string;
          status: string;
          version_no: number;
          parameters_json: { batch_id: string };
          as_of_at: Date;
          output_attachment_id: string | null;
          row_count: string | null;
        }>`SELECT id,status,version_no,parameters_json,as_of_at,output_attachment_id,row_count FROM report_jobs WHERE company_id=${actor.companyId} AND id=${id}::uuid AND report_code=${DEMO_REPORT}`.execute(
          trx,
        )
      ).rows[0];
      if (!job) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia');
      await this.batch(trx, actor, job.parameters_json.batch_id);
      return {
        id: job.id,
        status: job.status,
        version_no: job.version_no,
        report_code: DEMO_REPORT,
        as_of_at: job.as_of_at.toISOString(),
        output_attachment_id: job.output_attachment_id,
        output_available: job.status === 'COMPLETED',
        row_count: job.row_count,
      };
    });
  }
  private async attachment(trx: Trx, actor: ActorContext, id: string) {
    await this.authorize(trx, actor, 'attachment.read');
    await this.authorize(trx, actor, 'migration.read');
    const file = (
      await sql<{
        id: string;
        storage_key: string;
        file_name: string;
        mime_type: string;
        byte_size: string;
        sha256: string;
        owning_type: string;
        owning_id: string;
        accepted_evidence_json: Record<string, JsonValue>;
      }>`SELECT * FROM attachments WHERE company_id=${actor.companyId} AND id=${id}::uuid AND classification='DEMO_INTERNAL' AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows[0];
    if (!file || file.accepted_evidence_json?.result !== 'CLEAN')
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Attachment tidak tersedia');
    if (file.owning_type === 'migration_batch') await this.batch(trx, actor, file.owning_id);
    else if (file.owning_type === 'report_job') {
      await this.authorize(trx, actor, 'report.read');
      const job = (
        await sql<{
          parameters_json: { batch_id: string };
        }>`SELECT parameters_json FROM report_jobs WHERE company_id=${actor.companyId} AND id=${file.owning_id} AND output_attachment_id=${file.id} AND status='COMPLETED' AND report_code=${DEMO_REPORT}`.execute(
          trx,
        )
      ).rows[0];
      if (!job) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Output tidak tersedia');
      await this.batch(trx, actor, job.parameters_json.batch_id);
    } else throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Parent attachment tidak tersedia');
    return file;
  }
  async downloadInstruction(actor: ActorContext, id: string) {
    await this.db.transaction().execute((trx) => this.attachment(trx, actor, id));
    const cap = this.files.capability('download', actor.companyId, id, actor.userId);
    return {
      id,
      expires_at: new Date(cap.until).toISOString(),
      download_url: `/api/v1/attachments/${id}/content?until=${cap.until}&signature=${cap.signature}`,
    };
  }
  async download(actor: ActorContext, id: string, until: number, signature: string) {
    this.files.verifyCapability('download', actor.companyId, id, actor.userId, until, signature);
    return this.db.transaction().execute(async (trx) => {
      const file = await this.attachment(trx, actor, id);
      const bytes = await this.files.get(file.storage_key, {
        sha256: file.sha256,
        byte_size: Number(file.byte_size),
      });
      return { bytes, mime: file.mime_type };
    });
  }
}
