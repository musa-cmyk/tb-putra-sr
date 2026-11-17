import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryReadService, deliveryPageSchema } from './delivery-read.service.js';

@Controller('delivery-orders')
@RequireCompanyContext({ allowBranchScope: true })
@RequirePermission('delivery.order.read')
export class DeliveryReadController {
  constructor(private readonly service: DeliveryReadService) {}
  @Get()
  async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.read(req.actor, deliveryPageSchema.parse(query));
    reply.header('Cache-Control', 'no-store');
    return success(req, result.items, {
      next_cursor: result.next,
      page_size: result.items.length,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
  @Get(':deliveryId')
  async detail(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.read(req.actor, { limit: 1 }, z.string().uuid().parse(id));
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.detail!.version_no}"`);
    return success(req, result.detail!, {
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
}
