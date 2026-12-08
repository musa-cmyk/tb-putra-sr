import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { MigrationDemoService } from './migration.service.js';
import { TemplateImportService } from '../template-import/template-import.service.js';
import { ReportDispatcherService } from '../stock-demo-report/report-dispatcher.service.js';
import {
  approveCommand,
  batchCreate,
  completeCommand,
  intakeCommand,
  mappingCommand,
  versionCommand,
} from './migration.schemas.js';

const uuid = z.string().uuid();
const capability = z
  .object({
    until: z.coerce.number().int().positive(),
    signature: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

@Controller('migration-batches')
@RequireCompanyContext()
export class MigrationDemoController {
  constructor(
    private readonly service: MigrationDemoService,
    private readonly template: TemplateImportService,
  ) {}
  /** IMP-01: TEMPLATE batches (store CSV templates) share these MCA routes with the DEMO pipeline. */
  private async isTemplate(request: AuthenticatedRequest, id: string) {
    return (await this.template.sourceOf(request.actor.companyId, id)) === 'TEMPLATE';
  }
  @Get()
  @RequirePermission('migration.read')
  async list(@Req() request: AuthenticatedRequest, @Query('source_system') source?: string) {
    if (source === 'TEMPLATE') return success(request, await this.template.list(request.actor));
    return success(request, await this.service.read(request.actor));
  }
  @Get(':id')
  @RequirePermission('migration.read')
  async read(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const batch = uuid.parse(id);
    if (await this.isTemplate(request, batch))
      return success(request, await this.template.read(request.actor, batch));
    return success(request, await this.service.read(request.actor, batch));
  }
  /** IMP-02 (MIG-API-014): the Pemeriksa approves all prices of a template product import. */
  @Post(':id/price-approvals')
  @HttpCode(200)
  @RequirePermission('migration.approve')
  async approvePrices(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    const batch = uuid.parse(id);
    if (!(await this.isTemplate(request, batch)))
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Batch impor tidak tersedia');
    return success(request, await this.template.approvePrices(request.actor, key, batch));
  }
  @Get(':id/preview')
  @RequirePermission('migration.read')
  async preview(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    const batch = uuid.parse(id);
    if (await this.isTemplate(request, batch))
      return success(request, await this.template.preview(request.actor, batch));
    return success(request, await this.service.preview(request.actor, batch));
  }
  @Get(':id/rows')
  @RequirePermission('migration.read')
  async rows(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    const input = z
      .object({
        page_size: z.coerce.number().int().min(1).max(100).default(25),
        cursor: z.string().max(256).optional(),
      })
      .strict()
      .parse(query);
    const page = await this.service.pageRows(
      request.actor,
      uuid.parse(id),
      input.page_size,
      input.cursor,
    );
    return success(request, page.rows, {
      page_size: input.page_size,
      next_cursor: page.next_cursor,
    });
  }
  @Post()
  @HttpCode(201)
  @RequirePermission('migration.manage')
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    if ((body as { source_system?: unknown } | null)?.source_system === 'TEMPLATE')
      return success(request, await this.template.create(request.actor, key, body));
    return success(request, await this.service.create(request.actor, key, batchCreate.parse(body)));
  }
  @Post(':id/files')
  @HttpCode(201)
  @RequirePermission('migration.manage')
  async files(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    if (await this.isTemplate(request, uuid.parse(id)))
      return success(request, await this.template.upload(request.actor, key, id, body));
    const input = intakeCommand.omit({ parent_id: true, parent_type: true }).parse(body);
    return success(
      request,
      await this.service.presign(request.actor, key, { ...input, parent_id: uuid.parse(id) }),
    );
  }
  @Post(':id/map')
  @HttpCode(200)
  @RequirePermission('migration.manage')
  async map(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    if (await this.isTemplate(request, uuid.parse(id)))
      return success(
        request,
        await this.template.map(
          request.actor,
          key,
          id,
          versionCommand.parse(body).expected_version,
        ),
      );
    const input = mappingCommand.parse(body);
    return success(
      request,
      await this.service.map(request.actor, key, uuid.parse(id), input.expected_version),
    );
  }
  @Post(':id/validate')
  @HttpCode(202)
  @RequirePermission('migration.validate')
  async validate(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const target = (await this.isTemplate(request, uuid.parse(id))) ? this.template : this.service;
    return success(
      request,
      await target.validate(
        request.actor,
        key,
        uuid.parse(id),
        versionCommand.parse(body).expected_version,
      ),
    );
  }
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('migration.approve')
  async approve(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = approveCommand.parse(body);
    const target = (await this.isTemplate(request, uuid.parse(id))) ? this.template : this.service;
    return success(
      request,
      await target.approve(
        request.actor,
        key,
        uuid.parse(id),
        input.expected_version,
        input.expected_approval_version,
        input.comment,
      ),
    );
  }
  @Post(':id/commit')
  @HttpCode(200)
  @RequirePermission('migration.commit')
  async commit(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const target = (await this.isTemplate(request, uuid.parse(id))) ? this.template : this.service;
    return success(
      request,
      await target.commit(
        request.actor,
        key,
        uuid.parse(id),
        versionCommand.parse(body).expected_version,
      ),
    );
  }
  @Post(':id/reconcile')
  @HttpCode(200)
  @RequirePermission('reconciliation.run')
  async reconcile(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const target = (await this.isTemplate(request, uuid.parse(id))) ? this.template : this.service;
    return success(
      request,
      await target.reconcile(
        request.actor,
        key,
        uuid.parse(id),
        versionCommand.parse(body).expected_version,
      ),
    );
  }
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('migration.manage')
  async cancel(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const target = (await this.isTemplate(request, uuid.parse(id))) ? this.template : this.service;
    return success(
      request,
      await target.cancel(
        request.actor,
        key,
        uuid.parse(id),
        versionCommand.parse(body).expected_version,
      ),
    );
  }
}

@Controller('attachments')
@RequireCompanyContext()
export class DemoAttachmentsController {
  constructor(
    private readonly service: MigrationDemoService,
    private readonly reports: ReportDispatcherService,
  ) {}
  @Post('presign')
  @HttpCode(201)
  @RequirePermission('attachment.create')
  async presign(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.presign(request.actor, key, intakeCommand.parse(body)),
    );
  }
  @Put(':id/upload')
  @HttpCode(200)
  @RequirePermission('attachment.create')
  async upload(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Body() body: unknown,
  ) {
    const cap = capability.parse(query);
    if (!Buffer.isBuffer(body) || request.headers['content-type'] !== 'application/octet-stream')
      throw AppError.validation('file', 'RAW_BYTES_REQUIRED', 'Unggah file sebagai bytes');
    return success(
      request,
      await this.service.upload(request.actor, uuid.parse(id), body, cap.until, cap.signature),
    );
  }
  @Post('complete')
  @HttpCode(200)
  @RequirePermission('attachment.create')
  async complete(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.complete(request.actor, key, completeCommand.parse(body).file_id),
    );
  }
  @Get(':id/download')
  @RequirePermission('attachment.read')
  async instruction(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return success(request, await this.reports.instruction(request.actor, uuid.parse(id)));
  }
  @Get(':id/content')
  @RequirePermission('attachment.read')
  async content(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res() reply: FastifyReply,
  ) {
    const cap = capability.parse(query),
      file = await this.reports.download(request.actor, uuid.parse(id), cap.until, cap.signature);
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Disposition',
        'attachment; filename="demo-' + id + (file.mime === 'text/csv' ? '.csv"' : '.json"'),
      )
      .type(file.mime)
      .send(file.bytes);
  }
}

@Controller()
@RequireCompanyContext()
export class DemoReportsController {
  constructor(private readonly service: ReportDispatcherService) {}
  @Get('reports/catalog')
  @RequirePermission('report.read')
  async catalog(@Req() request: AuthenticatedRequest) {
    return success(request, await this.service.catalog(request.actor));
  }
  @Post('report-jobs')
  @HttpCode(202)
  @RequirePermission('report.generate')
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(request, await this.service.request(request.actor, key, body));
  }
  @Get('report-jobs/:id')
  @RequirePermission('report.read')
  async read(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return success(request, await this.service.read(request.actor, uuid.parse(id)));
  }
}
