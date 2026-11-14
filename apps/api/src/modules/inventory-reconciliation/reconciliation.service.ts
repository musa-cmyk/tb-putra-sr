import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import type { ReportDefinition } from '../files-reporting/report-registry.js';
import { InventoryReconciliationReader } from './reconciliation.reader.js';
import {
  InventoryReconciliationRuntime,
  PrivateReconciliationFiles,
  type PrivateCsvBinding,
  type VerifiedPrivateCsv,
} from './reconciliation.runtime.js';
import {
  checkedResult,
  digest,
  privateCsv,
  reconcile,
  REPORT_CODE,
  RUN_TYPE,
  runCommand,
  runScope,
  stable,
  type RunScope,
} from './reconciliation.schemas.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
const witness = z
  .object({
    definition_version: z.literal(1),
    scope: runScope,
    branch_id: uuid,
    session_id: uuid,
    security_epoch: z.number().int().min(0),
    request_id: z.string().min(1).max(96),
  })
  .strict();
interface Run {
  id: string;
  company_id: string;
  created_by: string;
  run_type: string;
  scope_json: unknown;
  status: string;
  result_json: unknown;
  started_at: Date;
  completed_at: Date | null;
}
const bindingSchema = z
  .object({
    run_id: uuid,
    company_id: uuid,
    warehouse_id: uuid,
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byte_size: z.number().int().positive().max(1048576),
    media_type: z.literal('text/csv'),
  })
  .strict();
const outputSchema = z
  .object({ snapshot: z.unknown(), csv: bindingSchema, generated_at: z.string().datetime() })
  .strict();
const reportParameters = z.object({ definition_version: z.literal(1), run_id: uuid }).strict();
export const pageQuery = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(1024).optional(),
  })
  .strict();
const cursorSchema = z
  .object({
    run_id: uuid,
    company_id: uuid,
    warehouse_id: uuid,
    context_hash: z.string(),
    source_hash: z.string(),
    after: z.string(),
  })
  .strict();
const sourcePermissions = ['inventory.ledger.read', 'inventory.balance.read'] as const;

@Injectable()
export class InventoryReconciliationService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
    readonly idempotency: IdempotencyService,
    readonly runtime: InventoryReconciliationRuntime,
    readonly reader: InventoryReconciliationReader,
    readonly files: PrivateReconciliationFiles,
  ) {}

  private async authorize(
    trx: Trx,
    actor: ActorContext,
    permissions: readonly string[],
    scope: RunScope,
  ) {
    this.runtime.assertEnabled();
    const session = (
      await sql<{
        selected_branch_id: string | null;
        selected_warehouse_id: string | null;
        selected_counter_id: string | null;
      }>`
      SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id FROM users u
      JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      JOIN companies c ON c.id=u.company_id AND c.active
      WHERE u.company_id=${actor.companyId}::uuid AND u.id=${actor.userId}::uuid AND u.active
        AND u.account_status='ACTIVE' AND u.deleted_at IS NULL AND s.id=${actor.sessionId}::uuid
        AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch}
        AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp()
      FOR SHARE OF u,s`.execute(trx)
    ).rows[0];
    if (!session)
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi rekonsiliasi tidak lagi sah');
    const granted = await this.access.permissions(actor, trx),
      scopes = await this.access.scopes(actor, trx);
    if ([...permissions, ...sourcePermissions].some((p) => !granted.includes(p)))
      throw new AppError(403, 'FORBIDDEN', 'Izin rekonsiliasi dan sumber diperlukan');
    if (
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        session.selected_branch_id,
        session.selected_warehouse_id,
        session.selected_counter_id,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks rekonsiliasi tidak sah');
    const warehouse = (
      await sql<{
        branch_id: string;
      }>`SELECT w.branch_id FROM warehouses w JOIN branches b ON b.company_id=w.company_id AND b.id=w.branch_id AND b.active AND b.deleted_at IS NULL WHERE w.company_id=${actor.companyId}::uuid AND w.id=${scope.warehouse_id}::uuid AND w.active AND w.deleted_at IS NULL`.execute(
        trx,
      )
    ).rows[0];
    if (
      !warehouse ||
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        warehouse.branch_id,
        scope.warehouse_id,
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Sumber tidak tersedia pada scope ini');
    if (
      scope.location_id &&
      !(
        await sql`SELECT id FROM stock_locations WHERE company_id=${actor.companyId}::uuid AND id=${scope.location_id}::uuid AND warehouse_id=${scope.warehouse_id}::uuid AND branch_id=${warehouse.branch_id}::uuid`.execute(
          trx,
        )
      ).rows[0]
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lokasi sumber tidak tersedia');
    if (
      scope.sku_id &&
      !(
        await sql`SELECT id FROM product_skus WHERE company_id=${actor.companyId}::uuid AND id=${scope.sku_id}::uuid`.execute(
          trx,
        )
      ).rows[0]
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'SKU sumber tidak tersedia');
    const invalid = (
      await sql<{
        invalid: boolean;
      }>`SELECT EXISTS(SELECT 1 FROM stock_locations WHERE company_id=${actor.companyId}::uuid AND warehouse_id=${scope.warehouse_id}::uuid AND branch_id IS DISTINCT FROM ${warehouse.branch_id}::uuid) invalid`.execute(
        trx,
      )
    ).rows[0];
    if (!invalid || invalid.invalid)
      throw new AppError(409, 'SOURCE_INCOMPLETE', 'Relasi lokasi sumber tidak konsisten');
    return { branchId: warehouse.branch_id, contextHash: digest(stable(session)) };
  }
  private async row(trx: Trx, actor: ActorContext, id: string, lock = false) {
    const r = (
      await sql<Run>`SELECT id,company_id,created_by,run_type,scope_json,status,result_json,started_at,completed_at FROM reconciliation_runs WHERE company_id=${actor.companyId}::uuid AND id=${uuid.parse(id)}::uuid AND run_type=${RUN_TYPE} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!r) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Run rekonsiliasi tidak tersedia');
    return { row: r, witness: witness.parse(r.scope_json) };
  }
  private async evidence(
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
      entityType: 'reconciliation_run',
      entityId: id,
      action,
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      requestId: actor.requestId,
      aggregateType: 'reconciliation_run',
      aggregateId: id,
      eventType: action,
      payload: after,
    });
  }
  async request(actor: ActorContext, key: string, raw: unknown) {
    this.runtime.assertEnabled();
    this.requireFiles();
    const input = runCommand.parse(raw);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const authority = await this.authorize(trx, actor, ['reconciliation.run'], input.scope);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'recon.on_hand.request:' + actor.userId,
          key,
          requestHash: this.idempotency.requestHash(input),
        });
        if (claim.replay) {
          if (!claim.resourceId)
            throw new AppError(409, 'STATE_CONFLICT', 'Receipt belum tersedia');
          const r = await this.row(trx, actor, claim.resourceId);
          await this.authorize(trx, actor, ['reconciliation.run'], r.witness.scope);
          if (authority.branchId !== r.witness.branch_id)
            throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
          return { id: r.row.id, status: 'QUEUED' as const };
        }
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${actor.companyId + ':' + RUN_TYPE + ':' + input.scope.warehouse_id},0))`.execute(
          trx,
        );
        if (
          (
            await sql`SELECT id FROM reconciliation_runs WHERE company_id=${actor.companyId}::uuid AND run_type=${RUN_TYPE} AND scope_json->'scope'->>'warehouse_id'=${input.scope.warehouse_id} AND status IN('QUEUED','RUNNING')`.execute(
              trx,
            )
          ).rows[0]
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Run pada gudang ini masih berjalan');
        const id = randomUUID(),
          saved = witness.parse({
            definition_version: 1,
            scope: input.scope,
            branch_id: authority.branchId,
            session_id: actor.sessionId,
            security_epoch: actor.securityEpoch,
            request_id: actor.requestId,
          });
        await sql`INSERT INTO reconciliation_runs(id,company_id,run_type,scope_json,started_at,status,mismatch_count,created_by) VALUES(${id},${actor.companyId},${RUN_TYPE},${JSON.stringify(saved)}::jsonb,clock_timestamp(),'QUEUED',0,${actor.userId})`.execute(
          trx,
        );
        await this.evidence(trx, actor, id, 'inventory.reconciliation.requested', {
          run_id: id,
          run_type: RUN_TYPE,
          status: 'QUEUED',
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 202,
          responseJson: { id, status: 'QUEUED' },
          resourceType: 'reconciliation_run',
          resourceId: id,
        });
        return { id, status: 'QUEUED' as const };
      });
  }
  private completed(row: Run, saved: z.infer<typeof witness>) {
    const output = outputSchema.parse(row.result_json),
      snapshot = checkedResult(output.snapshot),
      binding = bindingSchema.parse(output.csv);
    if (
      snapshot.run_id !== row.id ||
      snapshot.company_id !== row.company_id ||
      snapshot.requested_by !== row.created_by ||
      snapshot.branch_id !== saved.branch_id ||
      stable(snapshot.scope) !== stable(saved.scope)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Binding snapshot berubah');
    const bytes = privateCsv(snapshot, output.generated_at);
    if (stable(binding) !== stable(this.binding(snapshot, bytes)))
      throw new AppError(409, 'STATE_CONFLICT', 'Binding CSV berubah');
    return { snapshot, binding, bytes };
  }
  private binding(
    snapshot: ReturnType<typeof checkedResult>,
    bytes: Uint8Array,
  ): PrivateCsvBinding {
    return {
      run_id: snapshot.run_id,
      company_id: snapshot.company_id,
      warehouse_id: snapshot.warehouse_id,
      source_hash: snapshot.source_hash,
      sha256: digest(bytes),
      byte_size: bytes.byteLength,
      media_type: 'text/csv',
    };
  }
  private requireFiles() {
    if (!this.files.configured())
      throw new AppError(409, 'DEPENDENCY_UNAVAILABLE', 'Adapter file privat belum dikonfigurasi');
  }
  private verified(actual: VerifiedPrivateCsv, expected: PrivateCsvBinding, now: Date) {
    const scanned = Date.parse(actual.scan.scanned_at),
      definition = Date.parse(actual.scan.definition_at);
    if (
      stable(bindingSchema.parse(actual.binding)) !== stable(expected) ||
      digest(actual.bytes) !== expected.sha256 ||
      actual.bytes.byteLength !== expected.byte_size ||
      !actual.scan.clean ||
      !actual.scan.signature_verified ||
      !Number.isFinite(scanned) ||
      !Number.isFinite(definition) ||
      definition > scanned ||
      scanned > now.getTime() ||
      now.getTime() - scanned > 86400000 ||
      scanned - definition > 86400000
    )
      throw new AppError(409, 'FILE_EVIDENCE_INVALID', 'Bukti file/pemindai privat belum sah');
  }
  async process(actor: ActorContext, rawId: string) {
    this.runtime.assertEnabled();
    this.requireFiles();
    const id = uuid.parse(rawId);
    let claimed = false,
      stage = 'AUTHORIZE';
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          const r = await this.row(trx, actor, id, true),
            saved = r.witness;
          const authority = await this.authorize(trx, actor, ['reconciliation.run'], saved.scope);
          if (
            r.row.created_by !== actor.userId ||
            saved.session_id !== actor.sessionId ||
            saved.security_epoch !== actor.securityEpoch
          )
            throw new AppError(403, 'FORBIDDEN', 'Worker tidak terikat requester');
          if (authority.branchId !== saved.branch_id)
            throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
          if (r.row.status === 'COMPLETED') {
            this.completed(r.row, saved);
            return { id, status: 'COMPLETED' as const };
          }
          if (r.row.status !== 'QUEUED')
            throw new AppError(409, 'STATE_CONFLICT', 'Run tidak dapat dijalankan');
          claimed = true;
          await sql`UPDATE reconciliation_runs SET status='RUNNING',version_no=version_no+1,updated_at=clock_timestamp(),updated_by=created_by WHERE id=${id} AND company_id=${actor.companyId} AND status='QUEUED'`.execute(
            trx,
          );
          stage = 'CAPTURE';
          const snapshot = reconcile(
            await this.reader.capture(trx, actor.companyId, authority.branchId, saved.scope),
            {
              companyId: actor.companyId,
              branchId: authority.branchId,
              runId: id,
              requestedBy: actor.userId,
              scope: saved.scope,
            },
          );
          const time = (await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx))
            .rows[0];
          if (!time) throw new AppError(409, 'SOURCE_INCOMPLETE', 'Waktu sumber belum tersedia');
          const bytes = privateCsv(snapshot, time.now.toISOString()),
            binding = this.binding(snapshot, bytes);
          stage = 'PRIVATE_CSV';
          await this.files.stageAndVerify(binding, bytes);
          const verified = await this.files.readAndVerify(binding);
          const scanTime = (await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx))
            .rows[0];
          if (!scanTime)
            throw new AppError(409, 'SOURCE_INCOMPLETE', 'Waktu pemindai belum tersedia');
          this.verified(verified, binding, scanTime.now);
          stage = 'AUTHORIZE';
          await this.authorize(trx, actor, ['reconciliation.run'], saved.scope);
          stage = 'COMPLETE';
          await sql`UPDATE reconciliation_runs SET status='COMPLETED',version_no=version_no+1,updated_at=clock_timestamp(),updated_by=created_by,completed_at=clock_timestamp(),mismatch_count=${snapshot.mismatch_count},result_json=${JSON.stringify({ snapshot, csv: binding, generated_at: time.now.toISOString() })}::jsonb WHERE id=${id} AND company_id=${actor.companyId} AND status='RUNNING'`.execute(
            trx,
          );
          await this.evidence(trx, actor, id, 'inventory.reconciliation.completed', {
            run_id: id,
            row_count: snapshot.row_count,
            mismatch_count: snapshot.mismatch_count,
            source_hash: snapshot.source_hash,
          });
          stage = 'COMMIT';
          return { id, status: 'COMPLETED' as const };
        });
    } catch (error) {
      // Completion/commit uncertainty never returns data. A second transaction
      // observes current state; it cannot overwrite an already completed result.
      if (claimed)
        await this.db.transaction().execute(async (trx) => {
          const r = await this.row(trx, actor, id, true);
          if (r.row.status !== 'QUEUED') return;
          const code = error instanceof AppError ? error.code : 'RECONCILIATION_FAILED';
          await sql`UPDATE reconciliation_runs SET status='FAILED',version_no=version_no+1,updated_at=clock_timestamp(),updated_by=created_by,completed_at=clock_timestamp(),result_json=${JSON.stringify({ failure_code: code, failure_stage: stage })}::jsonb WHERE id=${id} AND company_id=${actor.companyId} AND status='QUEUED'`.execute(
            trx,
          );
          await this.evidence(trx, actor, id, 'inventory.reconciliation.failed', {
            run_id: id,
            failure_code: code,
            failure_stage: stage,
          });
        });
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'RECONCILIATION_FAILED', 'Run belum berhasil; hasil tidak dilepas');
    }
  }
  async read(actor: ActorContext, id: string, rawPage: unknown = {}) {
    this.runtime.assertEnabled();
    const page = pageQuery.parse(rawPage);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const r = await this.row(trx, actor, id),
          authority = await this.authorize(trx, actor, ['reconciliation.read'], r.witness.scope);
        if (authority.branchId !== r.witness.branch_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          requestId: actor.requestId,
          action: 'inventory.reconciliation.read',
          entityType: 'reconciliation_run',
          entityId: r.row.id,
          after: { status: r.row.status },
        });
        if (r.row.status !== 'COMPLETED')
          return {
            id: r.row.id,
            status: r.row.status,
            mismatch_count: null,
            rows: [],
            next_cursor: null,
          };
        const { snapshot } = this.completed(r.row, r.witness);
        let after = '';
        if (page.cursor) {
          const decoded = Buffer.from(page.cursor, 'base64url');
          if (decoded.toString('base64url') !== page.cursor)
            throw new AppError(409, 'STATE_CONFLICT', 'Muat ulang cursor');
          let c: z.infer<typeof cursorSchema>;
          try {
            c = cursorSchema.parse(JSON.parse(decoded.toString('utf8')));
          } catch {
            throw new AppError(409, 'STATE_CONFLICT', 'Muat ulang cursor');
          }
          if (
            c.run_id !== r.row.id ||
            c.company_id !== actor.companyId ||
            c.warehouse_id !== snapshot.warehouse_id ||
            c.context_hash !== authority.contextHash ||
            c.source_hash !== snapshot.source_hash ||
            !snapshot.rows.some((row) => row.sku_id + ':' + row.stock_location_id === c.after)
          )
            throw new AppError(409, 'STATE_CONFLICT', 'Cursor/context berubah; muat ulang');
          after = c.after;
        }
        const remaining = snapshot.rows.filter(
            (row) => !after || row.sku_id + ':' + row.stock_location_id > after,
          ),
          rows = remaining.slice(0, page.page_size),
          last = rows.at(-1);
        const next =
          remaining.length > rows.length && last
            ? Buffer.from(
                stable({
                  run_id: r.row.id,
                  company_id: actor.companyId,
                  warehouse_id: snapshot.warehouse_id,
                  context_hash: authority.contextHash,
                  source_hash: snapshot.source_hash,
                  after: last.sku_id + ':' + last.stock_location_id,
                }),
              ).toString('base64url')
            : null;
        return {
          id: r.row.id,
          status: 'COMPLETED',
          data_as_of: snapshot.captured_at,
          row_count: snapshot.row_count,
          mismatch_count: snapshot.mismatch_count,
          rows,
          next_cursor: next,
        };
      });
  }
  async csv(actor: ActorContext, id: string) {
    try {
      return await this.privateCsvOutput(actor, id);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(409, 'EXPORT_FAILED', 'CSV belum dapat dilepas; bukti tidak lengkap');
    }
  }
  // Server-only report boundary. The caller supplies its *current* phase
  // permissions; no saved ALLOW or client snapshot is authoritative.
  async reportSource(trx: Trx, actor: ActorContext, id: string, permissions: readonly string[]) {
    this.runtime.assertEnabled();
    const r = await this.row(trx, actor, id);
    const authority = await this.authorize(
      trx,
      actor,
      ['reconciliation.read', ...permissions],
      r.witness.scope,
    );
    if (authority.branchId !== r.witness.branch_id)
      throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
    if (r.row.status !== 'COMPLETED')
      throw new AppError(409, 'STATE_CONFLICT', 'Run belum selesai');
    return { ...this.completed(r.row, r.witness), contextHash: authority.contextHash };
  }
  private async privateCsvOutput(actor: ActorContext, id: string) {
    this.runtime.assertEnabled();
    this.requireFiles();
    const permissions = [
      'reconciliation.read',
      'report.generate',
      'report.read',
      'attachment.read',
    ];
    const first = await this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const r = await this.row(trx, actor, id);
        const authority = await this.authorize(trx, actor, permissions, r.witness.scope);
        if (authority.branchId !== r.witness.branch_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
        if (r.row.status !== 'COMPLETED')
          throw new AppError(409, 'STATE_CONFLICT', 'Run belum selesai');
        return this.completed(r.row, r.witness);
      });
    const evidence = await this.files.readAndVerify(first.binding);
    const actual = { ...evidence, bytes: Buffer.from(evidence.bytes) };
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const r = await this.row(trx, actor, id);
        const authority = await this.authorize(trx, actor, permissions, r.witness.scope);
        if (authority.branchId !== r.witness.branch_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
        if (
          r.row.status !== 'COMPLETED' ||
          stable(this.completed(r.row, r.witness).binding) !== stable(first.binding)
        )
          throw new AppError(409, 'STATE_CONFLICT', 'Binding hasil berubah');
        const time = (await sql<{ now: Date }>`SELECT clock_timestamp() now`.execute(trx)).rows[0];
        if (!time) throw new AppError(409, 'SOURCE_INCOMPLETE', 'Waktu belum tersedia');
        this.verified(actual, first.binding, time.now);
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          requestId: actor.requestId,
          action: 'inventory.reconciliation.exported',
          entityType: 'reconciliation_run',
          entityId: r.row.id,
          after: { sha256: first.binding.sha256, byte_size: first.binding.byte_size },
        });
        return Buffer.from(actual.bytes);
      });
  }
  definition(): ReportDefinition {
    return {
      code: REPORT_CODE,
      name: 'Inventory on-hand reconciliation',
      formats: ['CSV'],
      sourcePermission: 'reconciliation.read',
      parse: (raw) => reportParameters.parse(raw),
      parent: async (parameters, trx) => {
        this.runtime.assertEnabled();
        const p = reportParameters.parse(parameters);
        const row = (
          await sql<Run>`SELECT id,company_id,scope_json,status FROM reconciliation_runs WHERE id=${p.run_id} AND run_type=${RUN_TYPE}`.execute(
            trx,
          )
        ).rows[0];
        if (!row || row.status !== 'COMPLETED') return null;
        const saved = witness.parse(row.scope_json);
        return {
          companyId: row.company_id,
          branchId: saved.branch_id,
          warehouseId: saved.scope.warehouse_id,
        };
      },
      configured: async (actor, parameters, trx) => {
        try {
          this.runtime.assertEnabled();
          this.requireFiles();
        } catch {
          return false;
        }
        if (!parameters) return false;
        const p = reportParameters.parse(parameters),
          r = await this.row(trx, actor, p.run_id);
        const authority = await this.authorize(
          trx,
          actor,
          ['reconciliation.read'],
          r.witness.scope,
        );
        if (authority.branchId !== r.witness.branch_id)
          throw new AppError(409, 'STATE_CONFLICT', 'Scope gudang berubah');
        if (r.row.status !== 'COMPLETED') return false;
        this.completed(r.row, r.witness);
        return true;
      },
    };
  }
}
