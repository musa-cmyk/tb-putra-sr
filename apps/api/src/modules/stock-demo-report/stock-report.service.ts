import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { StockFilesRuntime } from './stock-files.runtime.js';
import {
  checkedStockSnapshot,
  makeStockSnapshot,
  stockCommand,
  stockFilters,
  STOCK_REPORT,
  type StockFilters,
  type StockRow,
} from './stock-report.schemas.js';
type Trx = Transaction<DatabaseSchema>;
interface Location {
  id: string;
  branch_id: string | null;
  warehouse_id: string | null;
}
interface Job {
  id: string;
  company_id: string;
  requested_by: string;
  request_session_id: string;
  request_security_epoch: number;
  parameters_json: StockFilters;
  source_snapshot_json: unknown;
  status: string;
  version_no: number;
  as_of_at: Date;
  output_attachment_id: string | null;
  row_count: string | null;
}
@Injectable()
export class StockReportService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
    readonly idempotency: IdempotencyService,
    readonly files: StockFilesRuntime,
  ) {}
  onModuleInit() {
    if (this.files.enabled)
      setTimeout(() => {
        void this.resume().catch(() => undefined);
      }, 50).unref();
  }
  async resume() {
    this.files.assertEnabled();
    const jobs = await sql<{
      id: string;
    }>`SELECT id FROM report_jobs WHERE report_code=${STOCK_REPORT} AND status IN('QUEUED','RUNNING') ORDER BY created_at`.execute(
      this.db,
    );
    for (const job of jobs.rows) await this.runReport(job.id);
  }
  async authorize(trx: Trx, actor: ActorContext, permissions: readonly string[]) {
    this.files.assertEnabled();
    const session = (
      await sql<{
        selected_branch_id: string | null;
        selected_warehouse_id: string | null;
        selected_counter_id: string | null;
      }>`SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch} AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp() FOR SHARE OF u,s`.execute(
        trx,
      )
    ).rows[0];
    if (!session) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi laporan tidak lagi sah');
    const granted = await this.access.permissions(actor, trx),
      scopes = await this.access.scopes(actor, trx);
    if (permissions.some((p) => !granted.includes(p)))
      throw new AppError(403, 'FORBIDDEN', 'Izin laporan dan sumber diperlukan');
    if (
      !this.access.isContextAllowed(scopes, actor.companyId) ||
      !this.access.isContextAllowed(
        scopes,
        actor.companyId,
        session.selected_branch_id,
        session.selected_warehouse_id,
        session.selected_counter_id,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Cakupan laporan tidak sah');
    return scopes;
  }
  async locations(trx: Trx, actor: ActorContext, filters: StockFilters) {
    const scopes = await this.access.scopes(actor, trx);
    const warehouses = (
      await sql<{
        id: string;
        branch_id: string;
      }>`SELECT id,branch_id FROM warehouses WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows;
    const allowedWarehouses = new Set(
      warehouses
        .filter((w) => this.access.isContextAllowed(scopes, actor.companyId, w.branch_id, w.id))
        .map((w) => w.id),
    );
    const systemAllowed =
      this.access.isContextAllowed(scopes, actor.companyId) &&
      !scopes.some((s) => s.effect === 'DENY' && s.scope_type !== 'COMPANY');
    if (filters.branch_id) {
      const branch = (
        await sql`SELECT id FROM branches WHERE company_id=${actor.companyId} AND id=${filters.branch_id}::uuid AND active AND deleted_at IS NULL`.execute(
          trx,
        )
      ).rows[0];
      if (!branch || !this.access.isContextAllowed(scopes, actor.companyId, filters.branch_id))
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cakupan sumber tidak tersedia');
    }
    if (filters.warehouse_id && !allowedWarehouses.has(filters.warehouse_id))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cakupan sumber tidak tersedia');
    const all = (
      await sql<Location>`SELECT id,branch_id,warehouse_id FROM stock_locations WHERE company_id=${actor.companyId} AND active AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows;
    const allowed = all.filter(
      (l) =>
        (l.warehouse_id ? allowedWarehouses.has(l.warehouse_id) : systemAllowed) &&
        this.access.isContextAllowed(scopes, actor.companyId, l.branch_id, l.warehouse_id),
    );
    if (filters.location_id && !allowed.some((l) => l.id === filters.location_id))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Lokasi sumber tidak tersedia');
    return allowed.filter(
      (l) =>
        (!filters.branch_id || l.branch_id === filters.branch_id) &&
        (!filters.warehouse_id || l.warehouse_id === filters.warehouse_id) &&
        (!filters.location_id || l.id === filters.location_id),
    );
  }
  async capture(trx: Trx, actor: ActorContext, filters: StockFilters) {
    const locations = await this.locations(trx, actor, filters),
      ids = locations.map((l) => l.id);
    const conditions = [
      sql<boolean>`b.company_id=${actor.companyId}`,
      sql<boolean>`b.stock_location_id IN (${ids.length ? sql.join(ids.map((id) => sql`${id}::uuid`)) : sql`NULL::uuid`})`,
    ];
    if (filters.q)
      conditions.push(
        sql<boolean>`(sku.sku ILIKE ${'%' + filters.q + '%'} OR p.code ILIKE ${'%' + filters.q + '%'} OR p.name ILIKE ${'%' + filters.q + '%'})`,
      );
    if (filters.sku_id) conditions.push(sql<boolean>`b.sku_id=${filters.sku_id}::uuid`);
    if (!filters.include_zero)
      conditions.push(sql<boolean>`(b.qty_balance<>0 OR b.reserved_qty<>0)`);
    if (filters.anomaly_only) conditions.push(sql<boolean>`(b.qty_balance<0 OR b.available_qty<0)`);
    const rows = (
      await sql<
        Omit<StockRow, 'updated_at'> & { updated_at: Date }
      >`SELECT b.sku_id,sku.sku,p.code product_code,p.name product_name,u.code base_unit_code,b.stock_location_id,l.code location_code,l.location_type,br.code branch_code,w.code warehouse_code,b.qty_balance::text on_hand,b.reserved_qty::text reserved,b.available_qty::text available,(b.qty_balance<0 OR b.available_qty<0) negative_stock_anomaly,b.version_no,b.last_ledger_id,b.updated_at FROM stock_balances b JOIN product_skus sku ON sku.company_id=b.company_id AND sku.id=b.sku_id AND sku.active AND sku.deleted_at IS NULL JOIN products p ON p.company_id=sku.company_id AND p.id=sku.product_id AND p.active AND p.deleted_at IS NULL JOIN units u ON u.company_id=sku.company_id AND u.id=sku.base_unit_id AND u.active AND u.deleted_at IS NULL JOIN stock_locations l ON l.company_id=b.company_id AND l.id=b.stock_location_id AND l.active AND l.deleted_at IS NULL LEFT JOIN branches br ON br.company_id=l.company_id AND br.id=l.branch_id LEFT JOIN warehouses w ON w.company_id=l.company_id AND w.id=l.warehouse_id WHERE ${sql.join(conditions, sql` AND `)} ORDER BY b.updated_at DESC,b.sku_id DESC,b.stock_location_id DESC LIMIT 101`.execute(
        trx,
      )
    ).rows;
    if (rows.length > 100)
      throw new AppError(409, 'STATE_CONFLICT', 'Hasil melebihi 100 DATA; persempit filter');
    const times = (
      await sql<{
        as_of: Date;
        generated: Date;
      }>`SELECT transaction_timestamp() as_of,clock_timestamp() generated`.execute(trx)
    ).rows[0]!;
    return makeStockSnapshot({
      definition_version: 1,
      metric_version: 1,
      date_basis: 'posting',
      data_as_of: times.as_of.toISOString(),
      generated_at: times.generated.toISOString(),
      requested_by: actor.userId,
      filters,
      source_locations: locations.filter((l) => rows.some((r) => r.stock_location_id === l.id)),
      rows: rows.map((r) => ({ ...r, updated_at: r.updated_at.toISOString() })),
    });
  }
  private receipt(job: Job) {
    return {
      id: job.id,
      report_code: STOCK_REPORT,
      status: 'QUEUED',
      version_no: 1,
      output_available: false,
      as_of_at: job.as_of_at.toISOString(),
    };
  }
  async catalog(actor: ActorContext) {
    if (!this.files.enabled) return [];
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(trx, actor, ['report.read', 'inventory.balance.read']);
      return [
        {
          code: STOCK_REPORT,
          definition_version: 1,
          name: 'Kuantitas stok DEMO',
          formats: ['CSV'],
          asynchronous: true,
        },
      ];
    });
  }
  async request(actor: ActorContext, key: string, raw: unknown) {
    const input = stockCommand.parse(raw);
    let receipt: ReturnType<StockReportService['receipt']> | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        receipt = await this.db
          .transaction()
          .setIsolationLevel('repeatable read')
          .execute(async (trx) => {
            await this.authorize(trx, actor, [
              'report.generate',
              'report.read',
              'inventory.balance.read',
            ]);
            await this.locations(trx, actor, input.parameters_json);
            const claim = await this.idempotency.claim(trx, {
              companyId: actor.companyId,
              actorId: actor.userId,
              scope: 'report.stock.request:' + actor.userId,
              key,
              requestHash: this.idempotency.requestHash(input),
            });
            if (claim.replay) {
              if (!claim.resourceId) throw new AppError(409, 'STATE_CONFLICT', 'Receipt belum sah');
              return this.receipt(await this.job(trx, actor, claim.resourceId));
            }
            const snapshot = await this.capture(trx, actor, input.parameters_json),
              id = randomUUID();
            const job = (
              await sql<Job>`INSERT INTO report_jobs(id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,created_by,request_session_id,request_security_epoch,source_snapshot_json) VALUES(${id},${actor.companyId},${STOCK_REPORT},${actor.userId},${JSON.stringify(input.parameters_json)}::jsonb,${snapshot.data_as_of}::timestamptz,'CSV','QUEUED',${actor.userId},${actor.sessionId},${actor.securityEpoch},${JSON.stringify(snapshot)}::jsonb) RETURNING *`.execute(
                trx,
              )
            ).rows[0]!;
            await this.event(trx, actor, id, 'report.job.requested', {
              report_code: STOCK_REPORT,
              source_hash: snapshot.source_hash,
              row_count: snapshot.row_count,
            });
            const result = this.receipt(job);
            await this.idempotency.complete(trx, {
              id: claim.id,
              actorId: actor.userId,
              responseCode: 202,
              responseJson: result,
              resourceType: 'report_job',
              resourceId: id,
            });
            return result;
          });
        break;
      } catch (error) {
        const e = error as { code?: string; table?: string };
        if (
          attempt === 2 ||
          !(
            e.code === '40001' ||
            e.code === '40P01' ||
            (e.code === '23505' && e.table === 'idempotency_keys')
          )
        )
          throw error;
      }
    }
    if (!receipt) throw new AppError(409, 'STATE_CONFLICT', 'Permintaan belum tersimpan');
    setTimeout(() => {
      void this.runReport(receipt.id).catch(() => undefined);
    }, 0).unref();
    return receipt;
  }
  async job(trx: Trx, actor: ActorContext, id: string, lock = false) {
    await this.authorize(trx, actor, ['report.read', 'inventory.balance.read']);
    const job = (
      await sql<Job>`SELECT * FROM report_jobs WHERE company_id=${actor.companyId} AND requested_by=${actor.userId} AND id=${id}::uuid AND report_code=${STOCK_REPORT} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!job) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia');
    const snapshot = checkedStockSnapshot(job.source_snapshot_json),
      filters = stockFilters.parse(job.parameters_json);
    if (
      snapshot.requested_by !== actor.userId ||
      JSON.stringify(snapshot.filters) !== JSON.stringify(filters)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Snapshot sumber tidak sah');
    const locations = await this.locations(trx, actor, filters);
    if (
      snapshot.source_locations.some(
        (l) =>
          !locations.some(
            (now) =>
              now.id === l.id &&
              now.branch_id === l.branch_id &&
              now.warehouse_id === l.warehouse_id,
          ),
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Lokasi laporan tidak lagi diizinkan');
    return job;
  }
  async read(actor: ActorContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const job = await this.job(trx, actor, id),
        s = checkedStockSnapshot(job.source_snapshot_json);
      return {
        id: job.id,
        report_code: STOCK_REPORT,
        status: job.status,
        version_no: job.version_no,
        output_available: job.status === 'COMPLETED',
        output_attachment_id: job.status === 'COMPLETED' ? job.output_attachment_id : null,
        row_count: job.row_count,
        as_of_at: s.data_as_of,
        generated_at: s.generated_at,
        date_basis: 'posting',
        metric_version: 1,
        freshness_status: 'SNAPSHOT',
      };
    });
  }
  async runReport(id: string) {
    this.files.assertEnabled();
    try {
      await this.db.transaction().execute(async (trx) => {
        const raw = (
          await sql<Job>`SELECT * FROM report_jobs WHERE id=${id}::uuid AND report_code=${STOCK_REPORT} FOR UPDATE`.execute(
            trx,
          )
        ).rows[0];
        if (!raw || !['QUEUED', 'RUNNING'].includes(raw.status)) return;
        const actor: ActorContext = {
          companyId: raw.company_id,
          userId: raw.requested_by,
          sessionId: raw.request_session_id,
          securityEpoch: raw.request_security_epoch,
          requestId: randomUUID(),
        };
        await this.authorize(trx, actor, [
          'report.generate',
          'report.read',
          'inventory.balance.read',
        ]);
        const job = await this.job(trx, actor, id),
          s = checkedStockSnapshot(job.source_snapshot_json),
          bytes = Buffer.from(s.csv_base64, 'base64');
        if (job.status === 'QUEUED')
          await sql`UPDATE report_jobs SET status='RUNNING',version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
            trx,
          );
        const key = this.files.key(actor.companyId, id);
        await this.files.put(key, bytes, s);
        const scan = await this.files.scan(key, s, 'text/csv');
        await this.job(trx, actor, id);
        const attachment = randomUUID();
        await sql`INSERT INTO attachments(id,company_id,storage_key,file_name,mime_type,byte_size,sha256,classification,uploaded_by,uploaded_at,created_by,owning_type,owning_id,accepted_evidence_json) VALUES(${attachment},${actor.companyId},${key},'kuantitas-stok-demo.csv','text/csv',${s.byte_size},${s.sha256},'DEMO_INTERNAL',${actor.userId},now(),${actor.userId},'report_job',${id},${JSON.stringify(scan)}::jsonb)`.execute(
          trx,
        );
        await sql`UPDATE report_jobs SET status='COMPLETED',output_attachment_id=${attachment},row_count=${s.row_count},completed_at=now(),version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE id=${id}`.execute(
          trx,
        );
        await this.event(trx, actor, id, 'report.job.completed', {
          report_code: STOCK_REPORT,
          source_hash: s.source_hash,
          output_hash: s.sha256,
          row_count: s.row_count,
        });
      });
    } catch {
      await sql`UPDATE report_jobs SET status='FAILED',completed_at=now(),version_no=version_no+1,updated_at=now(),updated_by=requested_by,error_message='Laporan atau bukti file belum sah' WHERE id=${id}::uuid AND report_code=${STOCK_REPORT} AND status IN('QUEUED','RUNNING')`.execute(
        this.db,
      );
    }
  }
  async ownsAttachment(actor: ActorContext, id: string) {
    return (
      (
        await sql`SELECT a.id FROM attachments a JOIN report_jobs j ON j.company_id=a.company_id AND j.id=a.owning_id AND j.output_attachment_id=a.id WHERE a.id=${id}::uuid AND a.company_id=${actor.companyId} AND j.report_code=${STOCK_REPORT}`.execute(
          this.db,
        )
      ).rows.length > 0
    );
  }
  async ownsJob(actor: ActorContext, id: string) {
    return (
      (
        await sql`SELECT id FROM report_jobs WHERE id=${id}::uuid AND company_id=${actor.companyId} AND report_code=${STOCK_REPORT}`.execute(
          this.db,
        )
      ).rows.length > 0
    );
  }
  private async attachment(trx: Trx, actor: ActorContext, id: string) {
    await this.authorize(trx, actor, ['report.read', 'attachment.read', 'inventory.balance.read']);
    const file = (
      await sql<{
        id: string;
        owning_id: string;
        storage_key: string;
        mime_type: string;
        sha256: string;
        byte_size: string;
        accepted_evidence_json: unknown;
      }>`SELECT * FROM attachments WHERE id=${id}::uuid AND company_id=${actor.companyId} AND classification='DEMO_INTERNAL' AND owning_type='report_job' AND deleted_at IS NULL`.execute(
        trx,
      )
    ).rows[0];
    if (!file) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'File tidak tersedia');
    const job = await this.job(trx, actor, file.owning_id),
      s = checkedStockSnapshot(job.source_snapshot_json);
    if (
      job.status !== 'COMPLETED' ||
      job.output_attachment_id !== file.id ||
      file.sha256 !== s.sha256 ||
      Number(file.byte_size) !== s.byte_size ||
      file.mime_type !== 'text/csv'
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Bukti file tidak sah');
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
      return { bytes, mime: 'text/csv' };
    });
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
      action,
      entityType: 'report_job',
      entityId: id,
      requestId: actor.requestId,
      after: data,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      requestId: actor.requestId,
      aggregateType: 'report_job',
      aggregateId: id,
      eventType: action,
      payload: { report_job_id: id, ...data },
    });
  }
}
