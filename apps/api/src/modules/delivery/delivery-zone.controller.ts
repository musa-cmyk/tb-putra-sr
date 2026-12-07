import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryZoneService } from './delivery-zone.service.js';

// ZONE-01: delivery fee zones (list for cashiers; manage for the Owner).
@Controller('delivery-zones')
@RequireCompanyContext({ allowBranchScope: true })
export class DeliveryZoneController {
  constructor(private readonly service: DeliveryZoneService) {}

  @Get()
  @RequirePermission('master.delivery_zone.read')
  async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { include_inactive } = z
      .object({ include_inactive: z.enum(['true', 'false']).optional() })
      .strict()
      .parse(query);
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor, include_inactive === 'true'));
  }

  @Post()
  @RequirePermission('master.delivery_zone.manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.create(req.actor, key, body));
  }

  @Patch(':zoneId')
  @RequirePermission('master.delivery_zone.manage')
  async update(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('zoneId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.update(req.actor, key, id, body));
  }
}
