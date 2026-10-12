import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import {
  ReportRegistry,
  hasProtectedReportParameters,
  type ReportDefinition,
  type ReportParameters,
} from './report-registry.js';
type Trx = Transaction<DatabaseSchema>;
const requestSchema = z
  .object({
    report_code: z.string().regex(/^[A-Z][A-Z0-9_.-]{0,63}$/),
    format: z.enum(['CSV', 'PDF', 'XLSX']),
    parameters_json: z.record(z.string(), z.unknown()),
  })
  .strict();
interface JobRow {
  id: string;
  company_id: string;
  report_code: string;
  requested_by: string;
  parameters_json: ReportParameters;
  as_of_at: Date;
  format: 'CSV' | 'PDF' | 'XLSX';
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  version_no: number;
  output_attachment_id: string | null;
}
@Injectable()
export class ReportFoundationService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(ReportRegistry) readonly registry: ReportRegistry,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(OutboxService) readonly outbox: OutboxService,
  ) {}
  private async authorize(actor: ActorContext, permission: string, trx: Trx, lock = false) {
    const session = (
      await sql<{
        selected_branch_id: string | null;
        selected_warehouse_id: string | null;
        selected_counter_id: string | null;
      }>`SELECT s.id,s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
   WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
   AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch}
   AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp() ${lock ? sql`FOR SHARE OF u,s` : sql``}`.execute(
        trx,
      )
    ).rows[0];
    if (!session) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Sesi aktif diperlukan');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin laporan diperlukan');
    return session;
  }
  private definition(code: string) {
    const definition = this.registry.get(code);
    if (!definition) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia');
    return definition;
  }
  private parameters(definition: ReportDefinition, raw: unknown) {
    if (hasProtectedReportParameters(raw))
      throw AppError.validation(
        'parameters_json',
        'PROTECTED_PARAMETER',
        'Parameter privat tidak boleh masuk laporan',
      );
    const parameters = definition.parse(raw);
    if (hasProtectedReportParameters(parameters))
      throw new AppError(409, 'STATE_CONFLICT', 'Definisi laporan tidak aman');
    return parameters;
  }
  private async parent(
    actor: ActorContext,
    definition: ReportDefinition,
    parameters: ReportParameters,
    trx: Trx,
  ) {
    if (!(await this.access.hasPermission(actor, definition.sourcePermission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin sumber laporan diperlukan');
    const parent = await definition.parent(parameters, trx);
    if (
      !parent ||
      parent.companyId !== actor.companyId ||
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        parent.companyId,
        parent.branchId,
        parent.warehouseId,
        parent.counterId,
      )
    )
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia dalam cakupan Anda');
  }
  private view(row: JobRow) {
    return {
      id: row.id,
      report_code: row.report_code,
      requested_by: row.requested_by,
      parameters_json: row.parameters_json,
      as_of_at: row.as_of_at.toISOString(),
      format: row.format,
      status: row.status,
      version_no: row.version_no,
      output_attachment_id: null,
      output_available: false,
    };
  }
  private receipt(row: JobRow) {
    // Receipt permintaan asli tetap QUEUED; status terkini dibaca terpisah.
    return {
      id: row.id,
      report_code: row.report_code,
      as_of_at: row.as_of_at.toISOString(),
      format: row.format,
      status: 'QUEUED' as const,
      version_no: 1,
      output_attachment_id: null,
      output_available: false,
    };
  }
  private async job(actor: ActorContext, id: string, trx: Trx) {
    const row = (
      await sql<JobRow>`SELECT id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,version_no,output_attachment_id FROM report_jobs WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      )
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Job laporan tidak tersedia');
    const definition = this.definition(row.report_code),
      parameters = this.parameters(definition, row.parameters_json);
    await this.parent(actor, definition, parameters, trx);
    return { ...row, parameters_json: parameters };
  }
  async catalog(actor: ActorContext) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        const context = await this.authorize(actor, 'report.read', trx);
        if (
          !this.access.isContextAllowed(
            await this.access.scopes(actor, trx),
            actor.companyId,
            context.selected_branch_id,
            context.selected_warehouse_id,
            context.selected_counter_id,
          )
        )
          return { items: [] };
        const items = [];
        for (const definition of this.registry.list())
          if (await this.access.hasPermission(actor, definition.sourcePermission, trx))
            items.push({
              report_code: definition.code,
              name: definition.name,
              formats: [...definition.formats],
              available: await definition.configured(actor, undefined, trx),
              output_available: false,
            });
        return { items };
      });
  }
  async read(actor: ActorContext, rawId: string) {
    const id = z.string().uuid().parse(rawId);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        await this.authorize(actor, 'report.read', trx);
        return this.view(await this.job(actor, id, trx));
      });
  }
  async request(actor: ActorContext, key: string, raw: unknown) {
    const input = requestSchema.parse(raw);
    return this.db.transaction().execute(async (trx) => {
      await this.authorize(actor, 'report.generate', trx, true);
      await this.authorize(actor, 'report.read', trx);
      const definition = this.definition(input.report_code),
        parameters = this.parameters(definition, input.parameters_json);
      await this.parent(actor, definition, parameters, trx);
      if (!definition.formats.includes(input.format))
        throw AppError.validation('format', 'UNSUPPORTED_FORMAT', 'Format laporan tidak tersedia');
      if (!(await definition.configured(actor, parameters, trx)))
        throw new AppError(409, 'STATE_CONFLICT', 'Konfigurasi dan jalur file laporan belum sah');
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'report.job.request',
        key,
        requestHash: this.idempotency.requestHash({
          ...input,
          parameters_json: parameters,
          requested_by: actor.userId,
        }),
      });
      if (claim.replay) {
        if (!claim.resourceId)
          throw new AppError(409, 'STATE_CONFLICT', 'Hasil job belum tersedia');
        await this.authorize(actor, 'report.generate', trx);
        await this.authorize(actor, 'report.read', trx);
        return this.receipt(await this.job(actor, claim.resourceId, trx));
      }
      const id = randomUUID();
      const row = (
        await sql<JobRow>`INSERT INTO report_jobs(id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,created_by) VALUES(${id},${actor.companyId},${definition.code},${actor.userId},${JSON.stringify(parameters)}::jsonb,clock_timestamp(),${input.format},'QUEUED',${actor.userId}) RETURNING id,company_id,report_code,requested_by,parameters_json,as_of_at,format,status,version_no,output_attachment_id`.execute(
          trx,
        )
      ).rows[0]!;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'report.job.requested',
        entityType: 'report_job',
        entityId: id,
        requestId: actor.requestId,
        after: {
          report_code: definition.code,
          format: input.format,
          status: 'QUEUED',
          as_of_at: row.as_of_at.toISOString(),
        },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        requestId: actor.requestId,
        aggregateType: 'report_job',
        aggregateId: id,
        eventType: 'report.job.requested',
        payload: { report_job_id: id, report_code: definition.code },
      });
      const result = this.receipt(row);
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 202,
        responseJson: { id, status: 'QUEUED' },
        resourceType: 'report_job',
        resourceId: id,
      });
      return result;
    });
  }
  async output(actor: ActorContext, rawId: string) {
    const id = z.string().uuid().parse(rawId);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        await this.authorize(actor, 'report.read', trx);
        await this.authorize(actor, 'attachment.read', trx);
        await this.job(actor, id, trx);
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Bukti parent/scanner dan download file belum diaktifkan',
        );
      });
  }
}
