import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { SitePublicationService } from './site-publication.service.js';
import {
  siteCommandMetadata,
  sitePublishCommand,
  siteApprovalRequest,
} from './publication.schemas.js';
import { SiteApprovalRequestService } from './site-approval-request.service.js';

export function siteExpected(request: AuthenticatedRequest, value?: number) {
  const raw = request.headers['if-match'];
  if (raw === undefined && value === undefined)
    throw AppError.validation('expected_version', 'REQUIRED', 'Versi konfigurasi wajib diisi');
  if (raw !== undefined && (typeof raw !== 'string' || !/^"v(?:0|[1-9]\d*)"$/.test(raw)))
    throw AppError.validation('If-Match', 'INVALID_VERSION', 'ETag konfigurasi tidak sah');
  const header = typeof raw === 'string' ? Number(raw.slice(2, -1)) : undefined;
  const version = header ?? value;
  if (
    !Number.isSafeInteger(version) ||
    version! < 0 ||
    version! > 2147483647 ||
    (header !== undefined && value !== undefined && header !== value)
  )
    throw AppError.validation(
      'expected_version',
      'VERSION_MISMATCH',
      'Versi header dan isian harus sama',
    );
  return version!;
}

@Controller('publication/site')
@RequireCompanyContext()
export class SitePublicationController {
  constructor(
    @Inject(SitePublicationService) readonly service: SitePublicationService,
    @Inject(SiteApprovalRequestService) readonly requests: SiteApprovalRequestService,
  ) {}
  @Post('requests')
  @HttpCode(201)
  @RequirePermission('public.site.publish')
  async request(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() input: unknown,
  ) {
    const command = siteApprovalRequest.parse(input);
    const result = await this.requests.create(
      req.actor,
      key,
      siteExpected(req, command.expected_version),
      command,
    );
    reply.header('Cache-Control', 'no-store');
    return success(req, result);
  }
  @Get()
  @RequirePermission('public.site.read')
  async read(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    const state = await this.service.read(request.actor);
    reply.header('ETag', `"v${state.publication.version_no}"`);
    return success(request, state);
  }
  @Post('preview')
  @HttpCode(200)
  @RequirePermission('public.site.preview')
  async preview(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(request, await this.service.preview(request.actor, body));
  }
  @Post('publish')
  @HttpCode(200)
  @RequirePermission('public.site.publish')
  async publish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() input: unknown,
  ) {
    const { expected_version, expected_setting_versions, ...candidate } =
      sitePublishCommand.parse(input);
    const result = await this.service.command(
      req.actor,
      key,
      siteExpected(req, expected_version),
      expected_setting_versions,
      true,
      candidate,
    );
    reply.header('Cache-Control', 'no-store');
    reply.header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }
  @Post('unpublish')
  @HttpCode(200)
  @RequirePermission('public.site.publish')
  async unpublish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() input: unknown,
  ) {
    const { expected_version, expected_setting_versions } = siteCommandMetadata.parse(input);
    const result = await this.service.command(
      req.actor,
      key,
      siteExpected(req, expected_version),
      expected_setting_versions,
      false,
    );
    reply.header('Cache-Control', 'no-store');
    reply.header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }
}
