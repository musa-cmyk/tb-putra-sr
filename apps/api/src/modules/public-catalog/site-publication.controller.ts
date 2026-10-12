import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { SitePublicationService } from './site-publication.service.js';

@Controller('publication/site')
@RequireCompanyContext()
export class SitePublicationController {
  constructor(@Inject(SitePublicationService) readonly service: SitePublicationService) {}
  @Get()
  @RequirePermission('public.site.read')
  async read(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(request, await this.service.read(request.actor));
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
}
