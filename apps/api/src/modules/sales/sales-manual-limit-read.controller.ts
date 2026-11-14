import { Controller, Get, Inject, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesManualLimitReadService } from './sales-manual-limit-read.service.js';

@Controller()
export class SalesManualLimitReadController {
  constructor(@Inject(SalesManualLimitReadService) readonly service: SalesManualLimitReadService) {}
  @Get('sales-manual-limits')
  @RequirePermission('pricing.manual_limit.manage')
  async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor, query));
  }
  @Get('sales-manual-limit-targets')
  @RequirePermission('pricing.manual_limit.manage')
  async targets(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.targets(req.actor, query));
  }
}
