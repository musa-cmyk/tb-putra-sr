import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Database, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { ApprovalActionService } from '../approvals/approval-action.service.js';
import { CustomerMasterService } from '../customer-master/customer.service.js';
import { ProductSkuService } from '../reference-master/product-sku.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { CustomerImportHandler } from './customer.handler.js';
import { PRICE_ACTION, PRICE_SUBJECT } from '../pricing/pricing-approval.adapter.js';
import { ProductImportHandler } from './product.handler.js';
import { OpeningStockImportHandler } from './opening-stock.handler.js';
import { OpeningDepositImportHandler } from './opening-deposit.handler.js';
import { OpeningReceivableImportHandler } from './opening-receivable.handler.js';
import { SupplierImportHandler } from './supplier.handler.js';
import { OpeningPayableImportHandler } from './opening-payable.handler.js';
import { SupplierService } from '../purchasing/supplier.service.js';
import { SupplierInvoiceService } from '../purchasing/supplier-invoice.service.js';
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import {
  digest,
  json,
  stableJson,
  type ImportHandler,
  type TemplateRow,
  type Trx,
} from './handler.js';
import { decodeCsv, parseCsv, MAX_CSV_BYTES } from './csv.js';
import { TEMPLATES, templateCsv, type ImportTemplate } from './templates.js';

// IMP-01 (Owner 2026-12-08; MCA-v1.0): legacy import from the store's CSV templates.
// Upload -> inspect/parse (private copy + hash) -> map -> validate -> preview -> Pemeriksa approves
// (F0-B, approver <> maker) -> commit through the customer domain service in one transaction
// (replay-safe external identities) -> reconcile. Nothing reaches a business table before APPROVED.

export const TEMPLATE_SUBJECT = 'migration_batch_template';
export const TEMPLATE_ACTION = 'migration.template.approve';
const PROFILE_VERSION = 1;
const INSPECTOR = 'TBPSR_CSV_INSPECTION';

export type TemplateBatch = {
  id: string;
  company_id: string;
  source_system: string;
  import_type: string;
  status: string;
  version_no: number;
  created_by: string;
  file_id: string | null;
  mapping_id: string | null;
  approval_request_id: string | null;
  approved_snapshot_json: Record<string, JsonValue> | null;
  summary_json: Record<string, JsonValue>;
  reconciliation_json: JsonValue | null;
  created_at: Date;
};
export type { TemplateRow } from './handler.js';

export { stableJson } from './handler.js';
const version = z.number().int().positive().max(2147483646);
const createInput = z
  .object({
    source_system: z.literal('TEMPLATE'),
    source_version: z.literal('1').default('1'),
    import_type: z.enum([
      'CUSTOMER',
      'PRODUCT',
      'OPENING_STOCK',
      'OPENING_DEPOSIT',
      'OPENING_RECEIVABLE',
      'SUPPLIER',
      'OPENING_PAYABLE',
    ]),
  })
  .strict();
export const uploadInput = z
  .object({
    expected_version: version,
    file_name: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^\\/]+\.csv$/iu, 'Nama file harus berakhiran .csv'),
    content_base64: z
      .string()
      .min(1)
      .max(Math.ceil((MAX_CSV_BYTES * 4) / 3) + 4),
  })
  .strict();
const conflict = (message: string) => new AppError(409, 'STATE_CONFLICT', message);
const terminal = new Set([
  'COMMITTING',
  'COMMITTED',
  'RECONCILING',
  'RECONCILED',
  'CANCELLED',
  'SUPERSEDED',
]);

@Injectable()
export class TemplateImportService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(ApprovalRequestService) private readonly requests: ApprovalRequestService,
    @Inject(ApprovalActionService) private readonly actions: ApprovalActionService,
    @Inject(CustomerMasterService) customers: CustomerMasterService,
    @Inject(ProductSkuService) products: ProductSkuService,
    @Inject(PricingService) pricing: PricingService,
    @Inject(InventoryPostingService) inventory: InventoryPostingService,
    @Inject(SupplierService) suppliers: SupplierService,
    @Inject(SupplierInvoiceService) supplierInvoices: SupplierInvoiceService,
  ) {
    this.handlers = {
      CUSTOMER: new CustomerImportHandler(customers),
      PRODUCT: new ProductImportHandler(products, pricing, requests),
      OPENING_STOCK: new OpeningStockImportHandler(inventory),
      OPENING_DEPOSIT: new OpeningDepositImportHandler(),
      OPENING_RECEIVABLE: new OpeningReceivableImportHandler(),
      SUPPLIER: new SupplierImportHandler(suppliers),
      OPENING_PAYABLE: new OpeningPayableImportHandler(supplierInvoices),
    };
  }
  private readonly handlers: Record<string, ImportHandler>;
  handler(importType: string): ImportHandler {
    const h = this.handlers[importType];
    if (!h)
      throw AppError.validation('import_type', 'UNKNOWN_TEMPLATE', 'Jenis impor tidak dikenal.');
    return h;
  }
  /** Re-checks rows of a batch (validation, approval, commit). */
  async check(trx: Trx, b: TemplateBatch, rows: TemplateRow[]) {
    await this.handler(b.import_type).check(trx, b.company_id, rows);
  }

  template(importType: string): ImportTemplate {
    const t = TEMPLATES[importType];
    if (!t)
      throw AppError.validation('import_type', 'UNKNOWN_TEMPLATE', 'Jenis impor tidak dikenal.');
    return t;
  }
  templateFile(importType: string) {
    const t = this.template(importType);
    return { fileName: t.fileName, content: templateCsv(t), columns: t.columns };
  }

  /** Current session, the permission, and company-wide authority (MCA: migration is company scope). */
  async authorize(trx: Trx, actor: ActorContext, permission: string) {
    const identity =
      await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE'
        AND u.deleted_at IS NULL AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.security_epoch=${actor.securityEpoch} AND s.absolute_expires_at>clock_timestamp()
        AND s.idle_expires_at>clock_timestamp() FOR SHARE OF u,s`.execute(trx);
    if (!identity.rows[0])
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi tidak lagi sah');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin impor data diperlukan');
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
      throw new AppError(
        403,
        'SCOPE_FORBIDDEN',
        'Impor data memerlukan cakupan seluruh perusahaan',
      );
  }

  /** Source of a batch, for routing the shared /migration-batches endpoints. */
  async sourceOf(companyId: string, id: string): Promise<string | null> {
    return (
      (
        await sql<{ source_system: string }>`SELECT source_system FROM migration_batches
          WHERE company_id=${companyId} AND id=${id}::uuid`.execute(this.db)
      ).rows[0]?.source_system ?? null
    );
  }

  async batch(trx: Trx, companyId: string, id: string, lock = false): Promise<TemplateBatch> {
    const b = (
      await sql<TemplateBatch>`SELECT b.id,b.company_id,b.source_system,b.import_type,b.status,b.version_no,
          b.created_by,b.file_id,b.mapping_id,b.approved_snapshot_json,b.summary_json,b.reconciliation_json,
          b.created_at,COALESCE(b.approval_request_id,(SELECT r.id FROM approval_requests r
            WHERE r.company_id=b.company_id AND r.subject_type=${TEMPLATE_SUBJECT} AND r.subject_id=b.id
              AND r.subject_version_no=b.version_no ORDER BY r.requested_at DESC LIMIT 1)) approval_request_id
        FROM migration_batches b WHERE b.company_id=${companyId} AND b.id=${id}::uuid
          AND b.source_system='TEMPLATE' ${lock ? sql`FOR UPDATE OF b` : sql``}`.execute(trx)
    ).rows[0];
    if (!b) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Batch impor tidak tersedia');
    return b;
  }

  view(b: TemplateBatch) {
    return {
      id: b.id,
      status: b.status,
      version_no: b.version_no,
      source_system: 'TEMPLATE',
      source_version: '1',
      import_type: b.import_type,
      created_by: b.created_by,
      file_id: b.file_id,
      mapping_profile: b.mapping_id ? `TEMPLATE_${b.import_type}_v${PROFILE_VERSION}` : null,
      approval_request_id: b.approval_request_id,
      summary: {
        ...b.summary_json,
        ...(b.reconciliation_json ? { reconciliation: b.reconciliation_json } : {}),
      },
    };
  }

  async canRead(actor: ActorContext) {
    await this.db.transaction().execute((trx) => this.authorize(trx, actor, 'migration.read'));
  }

  async list(actor: ActorContext) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      const ids = (
        await sql<{
          id: string;
        }>`SELECT id FROM migration_batches WHERE company_id=${actor.companyId}
          AND source_system='TEMPLATE' ORDER BY created_at DESC,id DESC LIMIT 100`.execute(trx)
      ).rows;
      const out = [];
      for (const r of ids) out.push(this.view(await this.batch(trx, actor.companyId, r.id)));
      return out;
    });
  }
  async read(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      return this.view(await this.batch(trx, actor.companyId, id));
    });
  }
  async rows(trx: Trx, b: TemplateBatch): Promise<TemplateRow[]> {
    if (!b.file_id) return [];
    return (
      await sql<TemplateRow>`SELECT id,row_ref,entity_type,source_record_id,source_hash,raw_json,normalized_json,
          validation_status,issues_json,target_table,target_id FROM migration_rows
        WHERE company_id=${b.company_id} AND batch_id=${b.id} AND file_id=${b.file_id}
        ORDER BY length(row_ref),row_ref`.execute(trx)
    ).rows;
  }
  /** IMP-02: the draft price versions this batch created, with their F0-B requests. */
  private async priceRequests(trx: Trx, b: TemplateBatch) {
    return (
      await sql<{
        id: string;
        version_no: number;
        status: string;
      }>`SELECT r.id,r.version_no,r.status
        FROM approval_requests r
        JOIN price_list_items i ON i.company_id=r.company_id AND i.id=r.subject_id
        JOIN external_identifiers e ON e.company_id=i.company_id AND e.target_id=i.sku_id AND e.active
          AND e.source_system='TEMPLATE' AND e.entity_type='sku' AND e.migration_batch_id=${b.id}::uuid
        WHERE r.company_id=${b.company_id} AND r.subject_type=${PRICE_SUBJECT} AND r.action_code=${PRICE_ACTION}
        ORDER BY r.requested_at,r.id`.execute(trx)
    ).rows;
  }
  private priceSummary(requests: { status: string }[]) {
    return {
      total: requests.length,
      pending: requests.filter((r) => ['PENDING', 'IN_REVIEW'].includes(r.status)).length,
      approved: requests.filter((r) => r.status === 'APPROVED').length,
    };
  }

  /** IMP-02 (MIG-API-014): the Pemeriksa approves every price of this import with one action.
   * Each price keeps its own F0-B approval (the pricing engine and sales evidence depend on it). */
  async approvePrices(actor: ActorContext, key: string, id: string) {
    z.string().min(1).max(64).parse(key);
    const pending = await this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.approve');
      const b = await this.batch(trx, actor.companyId, id);
      if (
        b.import_type !== 'PRODUCT' ||
        !['COMMITTED', 'RECONCILING', 'RECONCILED'].includes(b.status)
      )
        throw conflict('Harga bisa disetujui sesudah barang disimpan.');
      return (await this.priceRequests(trx, b)).filter((r) =>
        ['PENDING', 'IN_REVIEW'].includes(r.status),
      );
    });
    const failed: string[] = [];
    for (const r of pending)
      try {
        await this.actions.record(actor, r.id, `${key}:${r.id}`, {
          action: 'APPROVE',
          expectedVersion: r.version_no,
          // OWNER-DIRECT-01: the Owner may have imported these prices; one reason covers the file.
          comment: 'Harga dari impor data lama',
        });
      } catch (e) {
        failed.push(e instanceof AppError ? e.message : 'gagal');
      }
    return this.db.transaction().execute(async (trx) => {
      const b = await this.batch(trx, actor.companyId, id);
      return {
        ...this.priceSummary(await this.priceRequests(trx, b)),
        failed: failed.length,
        ...(failed.length ? { reason: failed[0] } : {}),
      };
    });
  }

  async preview(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      const b = await this.batch(trx, actor.companyId, id);
      const rows = await this.rows(trx, b);
      return {
        ...this.view(b),
        ...(b.import_type === 'PRODUCT'
          ? { prices: this.priceSummary(await this.priceRequests(trx, b)) }
          : {}),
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

  private async event(trx: Trx, actor: ActorContext, id: string, action: string, data: object) {
    const payload = JSON.parse(json(data)) as Record<string, JsonValue>;
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'migration.template.' + action,
      entityType: 'migration_batch',
      entityId: id,
      requestId: actor.requestId,
      after: payload,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'migration_batch',
      aggregateId: id,
      eventType: 'migration.template.' + action,
      requestId: actor.requestId,
      payload,
    });
  }

  private async command<T>(
    actor: ActorContext,
    key: string,
    id: string | null,
    permission: string,
    kind: string,
    input: unknown,
    fn: (trx: Trx, b: TemplateBatch | null) => Promise<T>,
  ): Promise<T> {
    z.string().min(1).max(128).parse(key);
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, permission);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'MIG.TEMPLATE.' + kind,
        key,
        requestHash: this.idempotency.requestHash({ id, input }),
      });
      if (claim.replay) return claim.responseJson as T;
      const b = id ? await this.batch(trx, actor.companyId, id, true) : null;
      const result = await fn(trx, b);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: kind === 'CREATE' ? 201 : 200,
        responseJson: JSON.parse(json(result)) as JsonValue,
        resourceType: 'migration_batch',
        resourceId: id ?? (result as { id: string }).id,
      });
      return result;
    });
  }

  private expect(b: TemplateBatch, expected: number) {
    if (b.version_no !== expected)
      throw new AppError(409, 'VERSION_CONFLICT', 'Batch sudah berubah; muat ulang.');
  }
  private async noPendingReview(trx: Trx, b: TemplateBatch) {
    const open = await sql`SELECT 1 FROM approval_requests WHERE company_id=${b.company_id}
      AND subject_type=${TEMPLATE_SUBJECT} AND subject_id=${b.id} AND status IN('PENDING','IN_REVIEW')`.execute(
      trx,
    );
    if (open.rows.length)
      throw conflict(
        'Batch sedang menunggu Pemeriksa; batalkan pengajuannya dulu di menu Persetujuan.',
      );
  }
  private async move(trx: Trx, actor: ActorContext, id: string, status: string, extra = sql``) {
    await sql`UPDATE migration_batches SET status=${status},version_no=version_no+1,updated_at=now(),
      updated_by=${actor.userId} ${extra} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
      trx,
    );
  }

  async create(actor: ActorContext, key: string, raw: unknown) {
    const input = createInput.parse(raw);
    return this.command(actor, key, null, 'migration.manage', 'CREATE', input, async (trx) => {
      const id = randomUUID();
      await sql`INSERT INTO migration_batches(id,company_id,source_system,source_version,import_type,status,created_by)
        VALUES(${id},${actor.companyId},'TEMPLATE','1',${input.import_type},'DRAFT',${actor.userId})`.execute(
        trx,
      );
      await this.event(trx, actor, id, 'batch.created', { import_type: input.import_type });
      return this.view(await this.batch(trx, actor.companyId, id));
    });
  }

  /** MIG-API-004: register the CSV; it is inspected, hashed and kept privately (no business write). */
  async upload(actor: ActorContext, key: string, id: string, raw: unknown) {
    const input = uploadInput.parse(raw);
    const bytes = Buffer.from(input.content_base64, 'base64');
    if (bytes.toString('base64').replace(/=+$/u, '') !== input.content_base64.replace(/=+$/u, ''))
      throw AppError.validation('content_base64', 'INVALID_ENCODING', 'Isi file tidak terbaca.');
    const text = decodeCsv(bytes);
    const parsed = parseCsv(text);
    const sha = digest(bytes);
    return this.command(
      actor,
      key,
      id,
      'migration.manage',
      'UPLOAD',
      { expected: input.expected_version, file_name: input.file_name, sha },
      async (trx, b) => {
        this.expect(b!, input.expected_version);
        if (terminal.has(b!.status) || b!.status === 'VALIDATING')
          throw conflict('File batch ini tidak bisa diganti lagi.');
        await this.noPendingReview(trx, b!);
        const t = this.template(b!.import_type);
        const missing = t.columns.filter((c) => c.required && !parsed.header.includes(c.name));
        if (missing.length)
          throw AppError.validation(
            'file',
            'MISSING_COLUMNS',
            `Kolom wajib belum ada: ${missing.map((c) => c.name).join(', ')}. Gunakan template terbaru.`,
          );
        const unknown = parsed.header.filter((h) => !t.columns.some((c) => c.name === h));
        if (unknown.length)
          throw AppError.validation(
            'file',
            'UNKNOWN_COLUMNS',
            `Kolom tidak dikenal: ${unknown.join(', ')}. Gunakan template terbaru.`,
          );
        const dup = (
          await sql`SELECT 1 FROM migration_files WHERE company_id=${actor.companyId}
            AND migration_batch_id=${id}::uuid AND sha256=${sha}`.execute(trx)
        ).rows;
        if (dup.length) throw conflict('File yang sama sudah diunggah ke batch ini.');
        const fileId = randomUUID();
        await sql`INSERT INTO migration_files(id,company_id,migration_batch_id,original_name,media_type,sha256,byte_size,
            storage_key,schema_version,sheet_name,row_count,scan_status,scan_evidence_json,created_by)
          VALUES(${fileId},${actor.companyId},${id}::uuid,${input.file_name},'text/csv',${sha},${bytes.byteLength},
            ${'db:' + fileId},1,NULL,${parsed.rows.length},'CLEAN',
            ${json({ provider: INSPECTOR, version: 1, result: 'CLEAN', sha256: sha, byte_size: bytes.byteLength, checks: ['utf8', 'text_only', 'csv_structure', 'size', 'row_limit', 'columns'], malware_scan: 'NOT_AVAILABLE' })}::jsonb,
            ${actor.userId})`.execute(trx);
        await sql`INSERT INTO migration_file_contents(file_id,company_id,content)
          VALUES(${fileId},${actor.companyId},${bytes})`.execute(trx);
        await this.move(
          trx,
          actor,
          id,
          'FILE_UPLOADED',
          sql`,file_id=${fileId}::uuid,mapping_id=NULL`,
        );
        await this.event(trx, actor, id, 'file.registered', {
          file_id: fileId,
          sha256: sha,
          rows: parsed.rows.length,
        });
        return this.view(await this.batch(trx, actor.companyId, id));
      },
    );
  }

  /** MIG-API-005: the template's mapping profile (one per company and template version). */
  async map(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(actor, key, id, 'migration.manage', 'MAP', { expected }, async (trx, b) => {
      this.expect(b!, expected);
      if (!['FILE_UPLOADED', 'MAPPED'].includes(b!.status) || !b!.file_id)
        throw conflict('Unggah file dulu.');
      const t = this.template(b!.import_type);
      let mapping = (
        await sql<{
          id: string;
        }>`SELECT id FROM migration_mappings WHERE company_id=${actor.companyId}
          AND source_system='TEMPLATE' AND source_version='1' AND entity_type=${t.entityType}
          AND mapping_version=${PROFILE_VERSION}`.execute(trx)
      ).rows[0]?.id;
      if (!mapping) {
        mapping = randomUUID();
        await sql`INSERT INTO migration_mappings(id,company_id,source_system,source_version,entity_type,mapping_version,
            mapping_json,transform_version,created_by)
          VALUES(${mapping},${actor.companyId},'TEMPLATE','1',${t.entityType},${PROFILE_VERSION},
            ${json({ template: t.fileName, columns: t.columns.map((c) => ({ name: c.name, required: c.required })), target: t.targetTable })}::jsonb,
            1,${actor.userId})`.execute(trx);
      }
      await this.move(
        trx,
        actor,
        id,
        'MAPPED',
        sql`,mapping_id=${mapping}::uuid,mapping_version=${PROFILE_VERSION}`,
      );
      await this.event(trx, actor, id, 'mapping.selected', { mapping_id: mapping });
      return this.view(await this.batch(trx, actor.companyId, id));
    });
  }

  private async content(trx: Trx, b: TemplateBatch) {
    const row = (
      await sql<{
        content: Buffer;
        sha256: string;
      }>`SELECT c.content,f.sha256 FROM migration_file_contents c
        JOIN migration_files f ON f.company_id=c.company_id AND f.id=c.file_id
        WHERE c.company_id=${b.company_id} AND c.file_id=${b.file_id}::uuid`.execute(trx)
    ).rows[0];
    if (!row || digest(row.content) !== row.sha256) throw conflict('Bukti file tidak utuh.');
    return parseCsv(decodeCsv(row.content));
  }

  /** What the Pemeriksa approves: the exact file, mapping, rows and referenced master data. */
  async snapshot(trx: Trx, b: TemplateBatch, rows: TemplateRow[]) {
    const file = (
      await sql<{
        sha256: string;
      }>`SELECT sha256 FROM migration_files WHERE company_id=${b.company_id}
        AND id=${b.file_id}::uuid`.execute(trx)
    ).rows[0]!;
    const dependencies = await this.handler(b.import_type).dependencies(trx, b.company_id, rows);
    return {
      file_id: b.file_id!,
      file_sha256: file.sha256,
      mapping_id: b.mapping_id!,
      mapping_version: PROFILE_VERSION,
      rows_sha256: digest(
        stableJson(
          rows.map((r) => ({
            row_ref: r.row_ref,
            source_record_id: r.source_record_id,
            source_hash: r.source_hash,
            normalized: r.normalized_json,
            target: r.target_id,
          })),
        ),
      ),
      dependencies_sha256: digest(stableJson(dependencies)),
    };
  }

  /** MIG-API-006: validate now (small files) and, when clean, ask the Pemeriksa. */
  async validate(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'migration.validate',
      'VALIDATE',
      { expected },
      async (trx, b) => {
        this.expect(b!, expected);
        if (!['MAPPED', 'FAILED', 'VALIDATED'].includes(b!.status) || !b!.mapping_id)
          throw conflict('Pilih pemetaan dulu.');
        await this.noPendingReview(trx, b!);
        // Checking again (e.g. after adding a missing customer type) goes back through MAPPED.
        if (b!.status === 'VALIDATED') await this.move(trx, actor, id, 'MAPPED');
        await this.move(trx, actor, id, 'VALIDATING');
        const parsed = await this.content(trx, b!);
        let rows = await this.rows(trx, b!);
        const fresh = !rows.length;
        if (fresh) rows = this.handler(b!.import_type).rows(parsed);
        await this.check(trx, b!, rows);
        for (const r of rows)
          if (fresh)
            await sql`INSERT INTO migration_rows(id,company_id,batch_id,file_id,row_ref,entity_type,source_system,
              source_version,source_record_id,source_hash,mapping_version,transform_version,raw_json,normalized_json,
              validation_status,issues_json,target_table,target_id,created_by)
            VALUES(${r.id},${actor.companyId},${id}::uuid,${b!.file_id}::uuid,${r.row_ref},${r.entity_type},'TEMPLATE','1',
              ${r.source_record_id},${r.source_hash},${PROFILE_VERSION},1,${json(r.raw_json)}::jsonb,
              ${json(r.normalized_json)}::jsonb,${r.validation_status},${json(r.issues_json)}::jsonb,
              ${r.target_table},${r.target_id}::uuid,${actor.userId})`.execute(trx);
          else
            await sql`UPDATE migration_rows SET validation_status=${r.validation_status},
              issues_json=${json(r.issues_json)}::jsonb,target_table=${r.target_table},target_id=${r.target_id}::uuid,
              version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${r.id}::uuid`.execute(trx);
        const errors = rows.filter((r) => r.validation_status === 'ERROR').length;
        const current = await this.batch(trx, actor.companyId, id);
        const snapshot = await this.snapshot(trx, current, rows);
        const summary = {
          total: rows.length,
          valid: rows.length - errors,
          error: errors,
          create: rows.filter((r) => r.validation_status === 'VALID' && !r.target_id).length,
          replay: rows.filter((r) => r.target_id).length,
        };
        await this.move(trx, actor, id, 'VALIDATED', sql`,summary_json=${json(summary)}::jsonb`);
        if (!errors) {
          await this.move(trx, actor, id, 'NEEDS_REVIEW');
          const review = await this.batch(trx, actor.companyId, id);
          await this.requests.createWithinTransaction(
            trx,
            actor,
            `mig-template-${id}-${review.version_no}`,
            {
              subjectType: TEMPLATE_SUBJECT,
              subjectId: id,
              actionCode: TEMPLATE_ACTION,
              expectedSubjectVersion: review.version_no,
              payloadSchemaVersion: 1,
              proposedPayload: {
                snapshot_id: randomUUID(),
                snapshot,
                maker_user_id: b!.created_by,
              },
            },
          );
        }
        await this.event(trx, actor, id, 'validation.completed', summary);
        return this.view(await this.batch(trx, actor.companyId, id));
      },
    );
  }

  /** MIG-API-008: the Pemeriksa approves through F0-B (never the maker). */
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
      await this.batch(trx, actor.companyId, id);
      const request = (
        await sql<{
          id: string;
        }>`SELECT id FROM approval_requests WHERE company_id=${actor.companyId}
          AND subject_type=${TEMPLATE_SUBJECT} AND subject_id=${id}::uuid AND subject_version_no=${expected}
          ORDER BY requested_at DESC LIMIT 1`.execute(trx)
      ).rows[0];
      if (!request) throw conflict('Pengajuan untuk Pemeriksa tidak tersedia.');
      return request.id;
    });
    return this.actions.record(
      actor,
      requestId,
      key,
      { action: 'APPROVE', expectedVersion: approvalVersion, ...(comment ? { comment } : {}) },
      {
        subjectType: TEMPLATE_SUBJECT,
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
        this.expect(b!, expected);
        if (terminal.has(b!.status)) throw conflict('Batch ini tidak bisa dibatalkan.');
        await this.noPendingReview(trx, b!);
        await this.move(trx, actor, id, 'CANCELLED');
        await this.event(trx, actor, id, 'batch.cancelled', {});
        return this.view(await this.batch(trx, actor.companyId, id));
      },
    );
  }

  /** MIG-API-009: write the approved rows through the domain services, all or nothing. */
  async commit(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'migration.commit',
      'COMMIT',
      { expected },
      async (trx, b) => {
        this.expect(b!, expected);
        if (b!.status !== 'APPROVED' || !b!.approved_snapshot_json || !b!.approval_request_id)
          throw conflict('Batch harus disetujui Pemeriksa dulu.');
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + '|TEMPLATE|' + b!.import_type},0))`.execute(
          trx,
        );
        const decision = (
          await sql`SELECT 1 FROM approval_requests
          WHERE company_id=${actor.companyId} AND id=${b!.approval_request_id}::uuid
            AND subject_type=${TEMPLATE_SUBJECT} AND subject_id=${id}::uuid AND status='APPROVED'`.execute(
            trx,
          )
        ).rows[0];
        if (!decision) throw conflict('Bukti persetujuan belum sah.');
        const rows = await this.rows(trx, b!);
        await this.check(trx, b!, rows);
        if (!rows.length || rows.some((r) => r.validation_status !== 'VALID'))
          throw conflict('Data berubah sejak disetujui; periksa ulang batch ini.');
        const current = await this.snapshot(trx, b!, rows);
        const approved = (b!.approved_snapshot_json as { snapshot?: unknown }).snapshot;
        if (stableJson(current) !== stableJson(approved))
          throw conflict('File, data, atau data master berubah sejak disetujui; periksa ulang.');
        await this.move(trx, actor, id, 'COMMITTING');
        const handler = this.handler(b!.import_type),
          context = new Map<string, string>();
        let created = 0,
          replayed = 0;
        for (const r of rows) {
          const replay = Boolean(r.target_id);
          const target = r.target_id ?? (await handler.write(trx, actor, id, r, context));
          await sql`UPDATE migration_rows SET validation_status=${replay ? 'REPLAYED' : 'COMMITTED'},
              target_table=${handler.targetTable},target_id=${target}::uuid,version_no=version_no+1,
              updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${r.id}::uuid`.execute(trx);
          if (replay) replayed++;
          else created++;
        }
        await this.move(
          trx,
          actor,
          id,
          'COMMITTED',
          sql`,committed_at=now(),summary_json=summary_json||${json({ created, replayed })}::jsonb`,
        );
        await this.event(trx, actor, id, 'batch.committed', {
          created,
          replayed,
          total: rows.length,
        });
        return this.view(await this.batch(trx, actor.companyId, id));
      },
    );
  }

  /** MIG-API-010: prove every row reached exactly its record with the same identity. */
  async reconcile(actor: ActorContext, key: string, id: string, expected: number) {
    return this.command(
      actor,
      key,
      id,
      'reconciliation.run',
      'RECONCILE',
      { expected },
      async (trx, b) => {
        this.expect(b!, expected);
        if (b!.status !== 'COMMITTED') throw conflict('Batch belum disimpan.');
        await this.move(trx, actor, id, 'RECONCILING');
        const rows = await this.rows(trx, b!);
        const differences: string[] = [];
        const handler = this.handler(b!.import_type);
        for (const r of rows) {
          const difference = await handler.reconcile(trx, actor.companyId, r);
          if (difference) differences.push(`${r.row_ref}: ${difference}`);
        }
        const result = {
          source_rows: rows.length,
          matched: rows.length - differences.length,
          differences,
          result: differences.length ? 'DIFFERENCE' : 'MATCHED',
          at: new Date().toISOString(),
        };
        if (differences.length)
          throw conflict(`Pencocokan menemukan ${differences.length} selisih; hubungi pengembang.`);
        await this.move(
          trx,
          actor,
          id,
          'RECONCILED',
          sql`,reconciliation_json=${json(result)}::jsonb`,
        );
        await this.event(trx, actor, id, 'batch.reconciled', result);
        return this.view(await this.batch(trx, actor.companyId, id));
      },
    );
  }
}
