import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import type { AccessPolicyService } from '../identity-access/access-policy.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { OutboxService } from '../outbox/outbox.service.js';
import type { IdempotencyService } from '../idempotency/idempotency.service.js';
import type { ApprovalReadService } from '../approvals/approval-read.service.js';
import type {
  AttachmentEvidencePort,
  AttachmentMetadata,
} from '../files-reporting/attachment-evidence.js';
import { demoPngMaxBytes, verifyDemoPng } from '../files-reporting/demo-png.js';
import type { ScanEvidence } from '../migration-demo/demo-files.runtime.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { SalesFilesRuntime } from './sales-files.runtime.js';
import {
  authorizeSalesDraftGrant,
  authorizeSalesPosContext,
  type SalesPosContext,
} from './sales-draft-authority.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z.string().uuid();
export const salesFileInput = z
  .object({
    file_name: z
      .string()
      .min(5)
      .max(255)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*\.png$/i),
    mime_type: z.literal('image/png'),
    byte_size: z.number().int().min(1).max(demoPngMaxBytes),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export interface SalesFileRow {
  id: string;
  company_id: string;
  sales_order_id: string;
  order_version: number;
  branch_id: string;
  warehouse_id: string;
  counter_id: string;
  file_name: string;
  mime_type: string;
  byte_size: string;
  sha256: string;
  storage_key: string;
  status: string;
  attachment_id: string | null;
  scan_evidence_json: ScanEvidence | null;
  failure_code: string | null;
  maker_session_id: string;
  maker_security_epoch: number;
  created_by: string;
  version_no: number;
}
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

export class SalesFileService implements AttachmentEvidencePort {
  constructor(
    readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
    readonly idempotency: IdempotencyService,
    readonly approvals: ApprovalReadService,
    readonly runtime = new SalesDraftRuntime(),
    readonly files = new SalesFilesRuntime(),
  ) {}

  private context(row: SalesFileRow): SalesPosContext {
    return { branch_id: row.branch_id, warehouse_id: row.warehouse_id, counter_id: row.counter_id };
  }
  private async row(trx: Trx, actor: ActorContext, id: string, lock = false) {
    await this.runtime.assert(trx);
    this.files.assertEnabled();
    const row = (
      await sql<SalesFileRow>`SELECT * FROM sales_demo_file_intents WHERE company_id=${actor.companyId}
      AND id=${uuid.parse(id)}::uuid ${lock ? sql`FOR UPDATE` : sql`FOR SHARE`}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lampiran tidak tersedia.');
    return row;
  }
  private async permission(trx: Trx, actor: ActorContext, permission: string) {
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin lampiran diperlukan.');
  }
  private async maker(
    trx: Trx,
    actor: ActorContext,
    row: SalesFileRow,
    context: SalesPosContext,
    requireVersion = true,
  ) {
    await authorizeSalesPosContext(
      trx,
      actor,
      this.access,
      this.runtime,
      'sales.price.override',
      context,
    );
    await authorizeSalesDraftGrant(
      trx,
      actor,
      this.access,
      this.runtime,
      context,
      row.sales_order_id,
      true,
    );
    await this.permission(trx, actor, 'attachment.create');
    if (
      row.created_by !== actor.userId ||
      row.maker_session_id !== actor.sessionId ||
      row.maker_security_epoch !== actor.securityEpoch
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Intake milik sesi lain.');
    const order = (
      await sql<{ version_no: number; status: string }>`SELECT version_no,status FROM sales_orders
      WHERE company_id=${actor.companyId} AND id=${row.sales_order_id} FOR SHARE`.execute(trx)
    ).rows[0]!;
    if (
      order.status !== 'DRAFT' ||
      (requireVersion && order.version_no !== row.order_version) ||
      context.branch_id !== row.branch_id ||
      context.warehouse_id !== row.warehouse_id ||
      context.counter_id !== row.counter_id
    )
      throw new AppError(409, 'VERSION_CONFLICT', 'Draf berubah; buat intake pada versi terbaru.');
  }
  view(row: SalesFileRow) {
    return {
      id: row.id,
      order_id: row.sales_order_id,
      order_version: row.order_version,
      file_name: row.file_name,
      mime_type: row.mime_type,
      byte_size: Number(row.byte_size),
      sha256: row.sha256,
      status: row.status,
      attachment_id: row.attachment_id,
      failure_code: row.failure_code,
      version_no: row.version_no,
    };
  }
  private async event(trx: Trx, actor: ActorContext, row: SalesFileRow, action: string) {
    const data = {
      file_id: row.id,
      order_id: row.sales_order_id,
      sha256: row.sha256,
      status: row.status,
    };
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'sales.file.' + action,
      entityType: 'sales_demo_file_intent',
      entityId: row.id,
      requestId: actor.requestId,
      after: data,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'sales_demo_file_intent',
      aggregateId: row.id,
      eventType: 'sales.file.' + action,
      requestId: actor.requestId,
      payload: data,
    });
  }
  private async command<T extends object>(
    trx: Trx,
    actor: ActorContext,
    key: string,
    kind: string,
    input: unknown,
    work: () => Promise<T>,
  ) {
    const claim = await this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope: 'SALES.DEMO.FILE.' + kind,
      key,
      requestHash: this.idempotency.requestHash(input),
    });
    if (claim.replay) return claim.responseJson as T;
    const result = await work();
    await this.idempotency.complete(trx, {
      id: claim.id,
      actorId: actor.userId,
      responseCode: kind === 'INTAKE' ? 201 : 202,
      responseJson: asJson(result),
      resourceType: 'sales_demo_file_intent',
      resourceId: (result as { id: string }).id,
    });
    return result;
  }
  async presign(
    actor: ActorContext,
    key: string,
    orderId: string,
    version: number,
    raw: unknown,
    context: SalesPosContext,
  ) {
    const input = salesFileInput.parse(raw);
    const result = await this.db.transaction().execute(async (trx) => {
      await this.runtime.assert(trx);
      this.files.assertEnabled();
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sales-file:${actor.companyId}:${orderId}`},0))`.execute(
        trx,
      );
      const candidate = {
        id: randomUUID(),
        company_id: actor.companyId,
        sales_order_id: uuid.parse(orderId),
        order_version: version,
        ...context,
        ...input,
        byte_size: String(input.byte_size),
        created_by: actor.userId,
        maker_session_id: actor.sessionId,
        maker_security_epoch: actor.securityEpoch,
      } as SalesFileRow;
      await this.maker(trx, actor, candidate, context, false);
      return this.command(
        trx,
        actor,
        key,
        'INTAKE',
        { orderId, version, input, context },
        async () => {
          await this.maker(trx, actor, candidate, context);
          const pending =
            await sql`SELECT id FROM sales_demo_file_intents WHERE company_id=${actor.companyId} AND sales_order_id=${orderId}
          AND order_version=${version} AND created_by=${actor.userId} AND status IN ('UPLOADING','QUARANTINED','QUEUED','SCANNING')`.execute(
              trx,
            );
          if (pending.rows.length)
            throw new AppError(
              409,
              'STATE_CONFLICT',
              'Selesaikan intake lampiran yang masih aktif.',
            );
          const storage = this.files.key(actor.companyId, candidate.id);
          await sql`INSERT INTO sales_demo_file_intents(id,company_id,sales_order_id,order_version,branch_id,warehouse_id,counter_id,
          file_name,mime_type,byte_size,sha256,storage_key,maker_session_id,maker_security_epoch,created_by)
          VALUES(${candidate.id},${actor.companyId},${orderId},${version},${context.branch_id},${context.warehouse_id},${context.counter_id},
          ${input.file_name},'image/png',${input.byte_size},${input.sha256},${storage},${actor.sessionId},${actor.securityEpoch},${actor.userId})`.execute(
            trx,
          );
          const current = await this.row(trx, actor, candidate.id);
          await this.event(trx, actor, current, 'intent');
          return this.view(current);
        },
      );
    });
    const cap = this.files.capability('upload', actor.companyId, result.id, actor.userId);
    return {
      ...result,
      upload_url: `/api/v1/sales-price-files/${result.id}/upload?until=${cap.until}&signature=${cap.signature}`,
      expires_at: new Date(cap.until).toISOString(),
    };
  }
  async upload(
    actor: ActorContext,
    id: string,
    bytes: Buffer,
    until: number,
    signature: string,
    context: SalesPosContext,
  ) {
    this.files.verifyCapability('upload', actor.companyId, id, actor.userId, until, signature);
    verifyDemoPng(bytes);
    return this.db.transaction().execute(async (trx) => {
      const row = await this.row(trx, actor, id, true);
      await this.maker(trx, actor, row, context);
      if (!['UPLOADING', 'QUARANTINED'].includes(row.status))
        throw new AppError(409, 'STATE_CONFLICT', 'Intake sudah dikirim untuk diperiksa.');
      await this.files.put(row.storage_key, bytes, {
        sha256: row.sha256,
        byte_size: Number(row.byte_size),
      });
      if (row.status === 'UPLOADING') {
        await sql`UPDATE sales_demo_file_intents SET status='QUARANTINED',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, { ...row, status: 'QUARANTINED' }, 'uploaded');
      }
      return this.view(await this.row(trx, actor, id));
    });
  }
  async queue(actor: ActorContext, key: string, id: string, context: SalesPosContext) {
    return this.db.transaction().execute(async (trx) => {
      const row = await this.row(trx, actor, id, true);
      await this.maker(trx, actor, row, context, false);
      return this.command(trx, actor, key, 'COMPLETE', { id }, async () => {
        await this.maker(trx, actor, row, context);
        if (!['QUARANTINED', 'FAILED', 'QUEUED', 'SCANNING', 'CLEAN'].includes(row.status))
          throw new AppError(409, 'STATE_CONFLICT', 'Unggah file dahulu.');
        if (['QUARANTINED', 'FAILED'].includes(row.status)) {
          await this.files.get(row.storage_key, {
            sha256: row.sha256,
            byte_size: Number(row.byte_size),
          });
          await sql`UPDATE sales_demo_file_intents SET status='QUEUED',failure_code=NULL,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
          await this.event(trx, actor, { ...row, status: 'QUEUED' }, 'queued');
        }
        return this.view(await this.row(trx, actor, id));
      });
    });
  }
  async cancel(actor: ActorContext, key: string, id: string, context: SalesPosContext) {
    return this.db.transaction().execute(async (trx) => {
      const row = await this.row(trx, actor, id, true);
      await authorizeSalesPosContext(
        trx,
        actor,
        this.access,
        this.runtime,
        'sales.price.override',
        context,
      );
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        row.sales_order_id,
        true,
      );
      await this.permission(trx, actor, 'attachment.create');
      if (row.created_by !== actor.userId)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Intake tidak tersedia.');
      return this.command(trx, actor, key, 'CANCEL', { id }, async () => {
        if (
          !['UPLOADING', 'QUARANTINED', 'QUEUED', 'FAILED', 'REJECTED', 'CANCELLED'].includes(
            row.status,
          )
        )
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'File yang sedang dipindai atau accepted tidak dapat dibatalkan.',
          );
        if (row.status !== 'CANCELLED') {
          await sql`UPDATE sales_demo_file_intents SET status='CANCELLED',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
          await this.event(trx, actor, { ...row, status: 'CANCELLED' }, 'cancelled');
        }
        return this.view(await this.row(trx, actor, id));
      });
    });
  }
  async list(actor: ActorContext, orderId: string, context: SalesPosContext) {
    return this.db.transaction().execute(async (trx) => {
      await authorizeSalesPosContext(
        trx,
        actor,
        this.access,
        this.runtime,
        'sales.price.override',
        context,
      );
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        uuid.parse(orderId),
        true,
      );
      await this.permission(trx, actor, 'attachment.read');
      this.files.assertEnabled();
      return (
        await sql<SalesFileRow>`SELECT * FROM sales_demo_file_intents WHERE company_id=${actor.companyId}
        AND sales_order_id=${orderId} AND created_by=${actor.userId} ORDER BY created_at DESC,id DESC LIMIT 50`.execute(
          trx,
        )
      ).rows.map((row) => this.view(row));
    });
  }
  // Hanya launcher lokal terverifikasi yang memanggil ini sesudah browser/Next berhenti.
  // Tidak ada endpoint untuk menjalankan scanner dan tidak ada daemon otomatis.
  async process(actor: ActorContext, id: string) {
    return this.scanLock(actor, id, () => this.processLocked(actor, id));
  }
  private async scanLock<T>(actor: ActorContext, id: string, work: () => Promise<T>) {
    return this.db.transaction().execute(async (lock) => {
      await this.runtime.assert(lock);
      this.files.assertEnabled();
      const key = 'SALES.DEMO.FILE.SCAN:' + uuid.parse(actor.companyId) + ':' + uuid.parse(id);
      const result = await sql<{
        locked: boolean;
      }>`SELECT pg_try_advisory_xact_lock(hashtextextended(${key},0)) AS locked`.execute(lock);
      if (!result.rows[0]?.locked)
        throw new AppError(409, 'STATE_CONFLICT', 'Worker pemeriksaan masih aktif.');
      // Lock terikat koneksi/transaction worker, otomatis lepas bila proses mati.
      // Transaksi bisnis pendek di bawah tetap memakai koneksi tersendiri.
      return work();
    });
  }
  async recoverInterrupted(actor: ActorContext, id: string) {
    return this.scanLock(actor, id, () =>
      this.db.transaction().execute(async (trx) => {
        const row = await this.row(trx, actor, id, true);
        await this.maker(trx, actor, row, this.context(row), false);
        if (row.status === 'FAILED' && row.failure_code === 'SCAN_INTERRUPTED')
          return this.view(row);
        if (row.status !== 'SCANNING')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Tidak ada pemeriksaan terganggu untuk dipulihkan.',
          );
        await this.files.assertScanStopped(row.storage_key, {
          sha256: row.sha256,
          byte_size: Number(row.byte_size),
        });
        await sql`UPDATE sales_demo_file_intents SET status='FAILED',failure_code='SCAN_INTERRUPTED',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        const recovered = await this.row(trx, actor, id);
        await this.event(trx, actor, recovered, 'interrupted');
        return this.view(recovered);
      }),
    );
  }
  private async processLocked(actor: ActorContext, id: string) {
    const row = await this.db.transaction().execute(async (trx) => {
      const current = await this.row(trx, actor, id, true);
      await this.maker(trx, actor, current, this.context(current));
      if (current.status === 'CLEAN') return current;
      if (current.status !== 'QUEUED')
        throw new AppError(409, 'STATE_CONFLICT', 'File tidak sedang menunggu pemeriksaan.');
      await sql`UPDATE sales_demo_file_intents SET status='SCANNING',scan_started_at=now(),version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
        trx,
      );
      await this.event(trx, actor, { ...current, status: 'SCANNING' }, 'scanning');
      return current;
    });
    if (row.status === 'CLEAN') {
      await this.inspectForRow(row);
      return this.view(row);
    }
    try {
      const evidence = await this.files.scan(
        row.storage_key,
        { sha256: row.sha256, byte_size: Number(row.byte_size) },
        'image/png',
      );
      return await this.db.transaction().execute(async (trx) => {
        const current = await this.row(trx, actor, id, true);
        await this.maker(trx, actor, current, this.context(current));
        if (current.status !== 'SCANNING' || current.version_no !== row.version_no + 1)
          throw new AppError(409, 'STATE_CONFLICT', 'Pemeriksaan berubah.');
        await this.files.get(row.storage_key, {
          sha256: row.sha256,
          byte_size: Number(row.byte_size),
        });
        const attachment = randomUUID();
        await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by,owning_type,owning_id,accepted_evidence_json)
          VALUES(${attachment},${actor.companyId},${row.storage_key},${row.file_name},'image/png',${row.byte_size},${row.sha256},'DEMO_INTERNAL',${actor.userId},now(),${actor.userId},'sales_order',${row.sales_order_id},${JSON.stringify(evidence)}::jsonb)`.execute(
          trx,
        );
        await sql`UPDATE sales_demo_file_intents SET status='CLEAN',attachment_id=${attachment},scan_evidence_json=${JSON.stringify(evidence)}::jsonb,
          version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        const accepted = await this.row(trx, actor, id);
        await this.event(trx, actor, accepted, 'accepted');
        return this.view(accepted);
      });
    } catch (error) {
      await this.db.transaction().execute(async (trx) => {
        await this.runtime.assert(trx);
        const current = await this.row(trx, actor, id, true);
        if (current.status === 'SCANNING' && current.version_no === row.version_no + 1) {
          const rejected = error instanceof AppError && error.status === 422;
          await sql`UPDATE sales_demo_file_intents SET status=${rejected ? 'REJECTED' : 'FAILED'},failure_code=${rejected ? 'SCAN_REJECTED' : 'DEPENDENCY_OR_AUTHORITY_CHANGED'},
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
          await this.event(
            trx,
            actor,
            { ...current, status: rejected ? 'REJECTED' : 'FAILED' },
            'failed',
          );
        }
      });
      throw error;
    }
  }
  policy(metadata: AttachmentMetadata) {
    return Promise.resolve(
      this.files.enabled &&
        metadata.mime_type === 'image/png' &&
        metadata.classification === 'DEMO_INTERNAL'
        ? {
            maxBytes: BigInt(demoPngMaxBytes),
            mimeTypes: ['image/png'],
            classifications: ['DEMO_INTERNAL'],
          }
        : null,
    );
  }
  private async inspectForRow(row: SalesFileRow) {
    const receipt = row.scan_evidence_json;
    if (
      row.status !== 'CLEAN' ||
      !receipt ||
      receipt.provider !== 'ClamAV' ||
      receipt.engine_version !== '1.5.4' ||
      receipt.result !== 'CLEAN' ||
      receipt.sha256 !== row.sha256 ||
      receipt.byte_size !== Number(row.byte_size) ||
      receipt.mime_type !== 'image/png' ||
      !/^\d+$/.test(receipt.definition_version)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Bukti pemeriksaan tidak sah.');
    const scanned = Date.parse(receipt.scanned_at),
      built = Date.parse(receipt.definition_built_at);
    if (
      !Number.isFinite(scanned) ||
      !Number.isFinite(built) ||
      scanned < built ||
      scanned - built > 86400000 ||
      scanned > Date.now() + 30000
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Waktu pemeriksaan tidak sah.');
    const bytes = await this.files.get(row.storage_key, {
      sha256: row.sha256,
      byte_size: Number(row.byte_size),
    });
    return { bytes, detectedMime: verifyDemoPng(bytes), accepted: true, scan: 'CLEAN' as const };
  }
  async inspect(metadata: AttachmentMetadata) {
    return this.db.transaction().execute(async (trx) => {
      await this.runtime.assert(trx);
      this.files.assertEnabled();
      const row = (
        await sql<SalesFileRow>`SELECT f.* FROM sales_demo_file_intents f JOIN attachments a ON a.company_id=f.company_id AND a.id=f.attachment_id
        WHERE f.company_id=${metadata.company_id} AND f.storage_key=${metadata.storage_key} AND f.status='CLEAN'
        AND a.sha256=f.sha256 AND a.byte_size=f.byte_size AND a.mime_type=f.mime_type AND a.file_name=f.file_name
        AND a.owning_type='sales_order' AND a.owning_id=f.sales_order_id AND a.classification='DEMO_INTERNAL' AND a.deleted_at IS NULL
        AND a.accepted_evidence_json=f.scan_evidence_json FOR SHARE OF f,a`.execute(trx)
      ).rows[0];
      if (
        !row ||
        row.sha256 !== metadata.sha256 ||
        row.byte_size !== metadata.byte_size ||
        row.file_name !== metadata.file_name
      )
        return null;
      return this.inspectForRow(row);
    });
  }
  private async readAuthority(
    trx: Trx,
    actor: ActorContext,
    attachmentId: string,
    context: SalesPosContext,
    approvalId?: string,
  ) {
    const row = (
      await sql<SalesFileRow>`SELECT f.* FROM sales_demo_file_intents f JOIN attachments a ON a.company_id=f.company_id AND a.id=f.attachment_id
      WHERE f.company_id=${actor.companyId} AND a.id=${uuid.parse(attachmentId)}::uuid AND f.status='CLEAN' AND a.deleted_at IS NULL FOR SHARE OF f,a`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lampiran tidak tersedia.');
    await this.permission(trx, actor, 'attachment.read');
    if (row.created_by === actor.userId) {
      await authorizeSalesPosContext(
        trx,
        actor,
        this.access,
        this.runtime,
        'sales.price.override',
        context,
      );
      await authorizeSalesDraftGrant(
        trx,
        actor,
        this.access,
        this.runtime,
        context,
        row.sales_order_id,
        true,
      );
    } else {
      if (!approvalId)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Assignment pemeriksaan diperlukan.');
      await authorizeSalesPosContext(
        trx,
        actor,
        this.access,
        this.runtime,
        'sales.price.below_minimum.approve',
        context,
      );
      const detail = await this.approvals.detail(actor, uuid.parse(approvalId));
      const linked = await (
        detail.data.subject_type === 'sales.order_confirmation'
          ? sql`SELECT r.id FROM approval_requests r JOIN sales_order_approval_bindings b ON b.company_id=r.company_id AND b.approval_request_id=r.id JOIN sales_order_approval_attempts att ON att.company_id=b.company_id AND att.id=b.attempt_id AND r.subject_id=att.id JOIN sales_manual_price_proposals p ON p.company_id=att.company_id AND p.id=att.proposal_id WHERE r.company_id=${actor.companyId} AND r.id=${approvalId} AND r.subject_type='sales.order_confirmation' AND r.requested_by<>${actor.userId} AND p.sales_order_id=${row.sales_order_id} AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.input_json->'lines') l,jsonb_array_elements_text(l->'attachment_ids') aid WHERE aid.value=${attachmentId}) AND p.branch_id=${context.branch_id} AND p.warehouse_id=${context.warehouse_id} AND p.counter_id=${context.counter_id}`
          : sql`SELECT r.id FROM approval_requests r JOIN sales_manual_price_proposals p ON p.company_id=r.company_id AND p.id=r.subject_id
        WHERE r.company_id=${actor.companyId} AND r.id=${approvalId} AND r.subject_type='sales.manual_price' AND r.requested_by<>${actor.userId}
        AND p.sales_order_id=${row.sales_order_id} AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.input_json->'lines') l,
          jsonb_array_elements_text(l->'attachment_ids') aid WHERE aid.value=${attachmentId})
        AND p.branch_id=${context.branch_id} AND p.warehouse_id=${context.warehouse_id} AND p.counter_id=${context.counter_id}`
      ).execute(trx);
      if (!detail || !linked.rows.length)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lampiran di luar assignment.');
    }
    return row;
  }
  async instruction(
    actor: ActorContext,
    attachmentId: string,
    context: SalesPosContext,
    approvalId?: string,
  ) {
    return this.db.transaction().execute(async (trx) => {
      await this.runtime.assert(trx);
      this.files.assertEnabled();
      const row = await this.readAuthority(trx, actor, attachmentId, context, approvalId);
      await this.inspectForRow(row);
      await this.readAuthority(trx, actor, attachmentId, context, approvalId);
      await this.event(trx, actor, row, 'download-instruction');
      const cap = this.files.capability('download', actor.companyId, attachmentId, actor.userId);
      return {
        id: attachmentId,
        download_url: `/api/v1/sales-price-attachments/${attachmentId}/content?until=${cap.until}&signature=${cap.signature}${approvalId ? '&approval_id=' + approvalId : ''}`,
        sha256: row.sha256,
        file_name: row.file_name,
        expires_at: new Date(cap.until).toISOString(),
      };
    });
  }
  async download(
    actor: ActorContext,
    id: string,
    until: number,
    signature: string,
    context: SalesPosContext,
    approvalId?: string,
  ) {
    this.files.verifyCapability('download', actor.companyId, id, actor.userId, until, signature);
    return this.db.transaction().execute(async (trx) => {
      await this.runtime.assert(trx);
      const row = await this.readAuthority(trx, actor, id, context, approvalId);
      const inspected = await this.inspectForRow(row);
      await this.readAuthority(trx, actor, id, context, approvalId);
      await this.event(trx, actor, row, 'downloaded');
      return inspected.bytes;
    });
  }
}
