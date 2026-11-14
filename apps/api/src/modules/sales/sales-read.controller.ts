import { Controller, Get, Inject, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesReadService } from './sales-read.service.js';
@Controller('sales-orders')
@RequirePermission('sales.order.read')
export class SalesReadController {
  constructor(@Inject(SalesReadService) readonly service: SalesReadService) {}
  private actor(req: AuthenticatedRequest) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai');
    return req.actor;
  }
  @Get() async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(this.actor(req), query));
  }
  @Get(':orderId') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
  ) {
    reply.header('Cache-Control', 'no-store');
    const data = await this.service.detail(this.actor(req), id);
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
}
