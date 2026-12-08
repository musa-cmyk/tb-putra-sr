import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { ApprovalActionService } from '../approvals/approval-action.service.js';
import { CustomerMasterService } from '../customer-master/customer.service.js';
import {
  customerCreate,
  matchPhone,
  matchText,
  normalizedText,
} from '../customer-master/customer.schemas.js';
import { decodeCsv, parseCsv, MAX_CSV_BYTES } from './csv.js';
import { TEMPLATES, templateCsv, type ImportTemplate } from './templates.js';

// IMP-01 (Owner 2026-12-08; MCA-v1.0): legacy import from the store's CSV templates.
// Upload -> inspect/parse (private copy + hash) -> map -> validate -> preview -> Pemeriksa approves
// (F0-B, approver <> maker) -> commit through the customer domain service in one transaction
// (replay-safe external identities) -> reconcile. Nothing reaches a business table before APPROVED.

type Trx = Transaction<DatabaseSchema>;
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
export type TemplateRow = {
  id: string;
  row_ref: string;
  entity_type: string;
  source_record_id: string;
  source_hash: string;
  raw_json: Record<string, string>;
  normalized_json: Record<string, string | null>;
  validation_status: string;
  issues_json: string[];
  target_table: string | null;
  target_id: string | null;
};

const json = (v: unknown) => JSON.stringify(v);
const digest = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
export const stableJson = (v: unknown): string => {
  const norm = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(norm)
      : x && typeof x === 'object'
        ? Object.fromEntries(
            Object.entries(x)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, y]) => [k, norm(y)]),
          )
        : x;
  return JSON.stringify(norm(v));
};
const version = z.number().int().positive().max(2147483646);
const createInput = z
  .object({
    source_system: z.literal('TEMPLATE'),
    source_version: z.literal('1').default('1'),
    import_type: z.enum(['CUSTOMER']),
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
    @Inject(CustomerMasterService) private readonly customers: CustomerMasterService,
  ) {}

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
  async preview(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, 'migration.read');
      const b = await this.batch(trx, actor.companyId, id);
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

  /** Customer rows from the CSV (raw kept as typed; normalized for checking and writing). */
  private customerRows(parsed: { header: string[]; rows: string[][] }): TemplateRow[] {
    const seen = new Set<string>();
    return parsed.rows.map((cells, i) => {
      const raw: Record<string, string> = {};
      parsed.header.forEach((h, j) => (raw[h] = cells[j] ?? ''));
      const get = (k: string) => {
        const v = normalizedText(raw[k] ?? '');
        return v === '' ? null : v;
      };
      const normalized: Record<string, string | null> = {
        customer_no: get('kode_pelanggan'),
        name: get('nama'),
        customer_type_code: get('jenis_pelanggan')?.toUpperCase() ?? null,
        alias: get('alias'),
        phone: get('telepon'),
        email: get('email')?.toLowerCase() ?? null,
        address_line: get('alamat'),
        city: get('kota'),
        province: get('provinsi'),
        postal_code: get('kode_pos'),
      };
      return {
        id: randomUUID(),
        row_ref: `baris ${i + 2}`,
        entity_type: 'customer',
        // A repeated code keeps its own staging key (the row is an error and is never saved).
        source_record_id: (() => {
          const code = normalized.customer_no ? String(normalized.customer_no) : null;
          const ref = code && !seen.has(code) ? code : `${code ?? 'TANPA-KODE'}#baris-${i + 2}`;
          if (code) seen.add(code);
          return ref.slice(0, 72);
        })(),
        source_hash: digest(stableJson(raw)),
        raw_json: raw,
        normalized_json: normalized,
        validation_status: 'VALID',
        issues_json: [],
        target_table: null,
        target_id: null,
      };
    });
  }

  /** Every check needed before (and again at) approval and commit. Mutates status/issues/target. */
  async checkCustomers(trx: Trx, companyId: string, rows: TemplateRow[]) {
    const codes = new Map<string, number>(),
      names = new Map<string, number>(),
      phones = new Map<string, number>();
    for (const r of rows) {
      const n = r.normalized_json;
      const bump = (m: Map<string, number>, k: unknown) =>
        typeof k === 'string' && m.set(k, (m.get(k) ?? 0) + 1);
      bump(codes, n.customer_no);
      bump(names, matchText(n.name as string | null));
      bump(phones, matchPhone(n.phone as string | null));
    }
    for (const r of rows) {
      const n = r.normalized_json;
      const issues: string[] = [];
      r.target_id = null;
      r.target_table = null;
      const parsed = customerCreate
        .omit({ customer_type_id: true, tax_number: true, identity_number: true })
        .safeParse({
          customer_no: n.customer_no ?? '',
          name: n.name ?? '',
          alias: n.alias,
          phone: n.phone,
          email: n.email,
        });
      if (!n.customer_no) issues.push('kode_pelanggan wajib diisi');
      if (!n.name) issues.push('nama wajib diisi');
      if (!parsed.success && n.customer_no && n.name)
        for (const e of parsed.error.issues)
          issues.push(
            e.path[0] === 'phone'
              ? 'telepon tidak valid'
              : e.path[0] === 'email'
                ? 'email tidak valid'
                : `${String(e.path[0])} tidak valid`,
          );
      if (n.postal_code && String(n.postal_code).length > 16)
        issues.push('kode_pos terlalu panjang');
      for (const [field, max] of [
        ['city', 96],
        ['province', 96],
      ] as const)
        if (n[field] && String(n[field]).length > max) issues.push(`${field} terlalu panjang`);
      const type = n.customer_type_code
        ? (
            await sql<{ id: string }>`SELECT id FROM customer_types WHERE company_id=${companyId}
              AND upper(code)=${n.customer_type_code} AND active AND deleted_at IS NULL`.execute(
              trx,
            )
          ).rows[0]
        : undefined;
      if (!n.customer_type_code) issues.push('jenis_pelanggan wajib diisi');
      else if (!type) issues.push(`jenis_pelanggan "${String(n.customer_type_code)}" belum ada`);
      if ((codes.get(String(n.customer_no)) ?? 0) > 1)
        issues.push('kode_pelanggan berulang di file');
      const nm = matchText(n.name as string | null),
        ph = matchPhone(n.phone as string | null);
      if (nm && (names.get(nm) ?? 0) > 1) issues.push('nama sama dengan baris lain di file');
      if (ph && (phones.get(ph) ?? 0) > 1) issues.push('telepon sama dengan baris lain di file');
      // Same legacy key imported before -> replay to that customer, never a second one.
      const known = n.customer_no
        ? (
            await sql<{ target_id: string }>`SELECT target_id FROM external_identifiers
              WHERE company_id=${companyId} AND source_system='TEMPLATE' AND entity_type='customer'
                AND source_record_id=${r.source_record_id} AND active`.execute(trx)
          ).rows[0]
        : undefined;
      if (known) {
        r.target_id = known.target_id;
        r.target_table = 'customers';
      } else if (n.customer_no) {
        const used = (
          await sql`SELECT 1 FROM customers WHERE company_id=${companyId}
            AND customer_no=${String(n.customer_no)}`.execute(trx)
        ).rows;
        if (used.length) issues.push('kode_pelanggan sudah dipakai pelanggan lain di aplikasi');
        const email = matchText(n.email as string | null),
          alias = matchText(n.alias as string | null);
        const similar = (
          await sql<{
            customer_no: string;
          }>`SELECT customer_no FROM customers WHERE company_id=${companyId}
            AND deleted_at IS NULL AND (name_match=${nm} OR alias_match=${nm}
              OR (${alias}::text IS NOT NULL AND (name_match=${alias} OR alias_match=${alias}))
              OR (${ph}::text IS NOT NULL AND phone_match=${ph})
              OR (${email}::text IS NOT NULL AND email_match=${email})) LIMIT 1`.execute(trx)
        ).rows[0];
        if (similar)
          issues.push(
            `mirip pelanggan ${similar.customer_no} yang sudah ada (nama/telepon/email); periksa dulu, tidak digabung otomatis`,
          );
      }
      r.normalized_json = { ...n, customer_type_id: type?.id ?? null };
      r.issues_json = issues;
      r.validation_status = issues.length ? 'ERROR' : 'VALID';
    }
  }

  /** What the Pemeriksa approves: the exact file, mapping, rows and referenced customer types. */
  async snapshot(trx: Trx, b: TemplateBatch, rows: TemplateRow[]) {
    const file = (
      await sql<{
        sha256: string;
      }>`SELECT sha256 FROM migration_files WHERE company_id=${b.company_id}
        AND id=${b.file_id}::uuid`.execute(trx)
    ).rows[0]!;
    const typeIds = [
      ...new Set(rows.map((r) => r.normalized_json.customer_type_id).filter(Boolean)),
    ] as string[];
    const types = typeIds.length
      ? (
          await sql<{ id: string; version_no: number }>`SELECT id,version_no FROM customer_types
            WHERE company_id=${b.company_id} AND id IN (${sql.join(typeIds.map((t) => sql`${t}::uuid`))})
            ORDER BY id FOR SHARE`.execute(trx)
        ).rows
      : [];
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
      dependencies_sha256: digest(stableJson(types)),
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
        if (fresh) rows = this.customerRows(parsed);
        await this.checkCustomers(trx, actor.companyId, rows);
        for (const r of rows)
          if (fresh)
            await sql`INSERT INTO migration_rows(id,company_id,batch_id,file_id,row_ref,entity_type,source_system,
              source_version,source_record_id,source_hash,mapping_version,transform_version,raw_json,normalized_json,
              validation_status,issues_json,target_table,target_id,created_by)
            VALUES(${r.id},${actor.companyId},${id}::uuid,${b!.file_id}::uuid,${r.row_ref},'customer','TEMPLATE','1',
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

  /** MIG-API-009: write the approved rows through the customer service, all or nothing. */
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
        await this.checkCustomers(trx, actor.companyId, rows);
        if (!rows.length || rows.some((r) => r.validation_status !== 'VALID'))
          throw conflict('Data berubah sejak disetujui; periksa ulang batch ini.');
        const current = await this.snapshot(trx, b!, rows);
        const approved = (b!.approved_snapshot_json as { snapshot?: unknown }).snapshot;
        if (stableJson(current) !== stableJson(approved))
          throw conflict(
            'File, data, atau jenis pelanggan berubah sejak disetujui; periksa ulang.',
          );
        await this.move(trx, actor, id, 'COMMITTING');
        let created = 0,
          replayed = 0;
        for (const r of rows) {
          if (r.target_id) {
            replayed++;
            await sql`UPDATE migration_rows SET validation_status='REPLAYED',target_table='customers',
              target_id=${r.target_id}::uuid,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
            WHERE company_id=${actor.companyId} AND id=${r.id}::uuid`.execute(trx);
            continue;
          }
          const n = r.normalized_json;
          const customer = (await this.customers.saveCustomer(
            actor,
            'imp-' + digest(id + '|' + r.source_record_id),
            {
              customer_no: String(n.customer_no),
              customer_type_id: String(n.customer_type_id),
              name: String(n.name),
              ...(n.alias ? { alias: String(n.alias) } : {}),
              ...(n.phone ? { phone: String(n.phone) } : {}),
              ...(n.email ? { email: String(n.email) } : {}),
            },
            undefined,
            undefined,
            trx,
          )) as { id: string };
          if (n.address_line)
            await this.customers.saveChild(
              actor,
              'customer_address',
              'imp-addr-' + digest(id + '|' + r.source_record_id),
              {
                customer_id: customer.id,
                address_type: 'DELIVERY',
                label: 'Alamat utama',
                address_line: String(n.address_line),
                ...(n.city ? { city: String(n.city) } : {}),
                ...(n.province ? { province: String(n.province) } : {}),
                ...(n.postal_code ? { postal_code: String(n.postal_code) } : {}),
                is_default: true,
              },
              undefined,
              undefined,
              customer.id,
              trx,
            );
          await sql`INSERT INTO external_identifiers(id,company_id,source_system,source_version,entity_type,source_record_id,
            source_hash,target_table,target_id,migration_batch_id,created_by)
          VALUES(${randomUUID()},${actor.companyId},'TEMPLATE','1','customer',${r.source_record_id},${r.source_hash},
            'customers',${customer.id}::uuid,${id}::uuid,${actor.userId})`.execute(trx);
          await sql`UPDATE migration_rows SET validation_status='COMMITTED',target_table='customers',
            target_id=${customer.id}::uuid,version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${r.id}::uuid`.execute(trx);
          created++;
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

  /** MIG-API-010: prove every row reached exactly its customer with the same identity. */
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
        for (const r of rows) {
          const n = r.normalized_json;
          const c = (
            await sql<{
              customer_no: string;
              name: string;
            }>`SELECT c.customer_no,c.name FROM customers c
            JOIN external_identifiers e ON e.company_id=c.company_id AND e.target_id=c.id AND e.active
              AND e.source_system='TEMPLATE' AND e.entity_type='customer' AND e.source_record_id=${r.source_record_id}
            WHERE c.company_id=${actor.companyId} AND c.id=${r.target_id}::uuid`.execute(trx)
          ).rows[0];
          if (!['COMMITTED', 'REPLAYED'].includes(r.validation_status) || !c)
            differences.push(`${r.row_ref}: pelanggan tidak ditemukan`);
          else if (
            r.validation_status === 'COMMITTED' &&
            (c.customer_no !== n.customer_no || c.name !== n.name)
          )
            differences.push(`${r.row_ref}: data pelanggan berbeda dari file`);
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
