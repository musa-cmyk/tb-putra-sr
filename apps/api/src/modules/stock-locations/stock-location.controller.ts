import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { StockLocationService, stockLocationPageSchema } from './stock-location.service.js';

// LOC-01: 05-api §5 master pattern for `stock-locations` (`admin.stock_location`).
@Controller('stock-locations')
@RequireCompanyContext({ allowBranchScope: true })
export class StockLocationController {
  constructor(private readonly service: StockLocationService) {}

  @Get()
  @RequirePermission('admin.stock_location.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.read(r.actor, stockLocationPageSchema.parse(q));
    s.header('Cache-Control', 'no-store');
    return success(r, result.items, {
      next_cursor: result.next,
      page_size: result.items.length,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }

  @Get(':id')
  @RequirePermission('admin.stock_location.read')
  async detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.read(
      r.actor,
      stockLocationPageSchema.parse({ limit: 1 }),
      z.string().uuid().parse(id).toLowerCase(),
    );
    const row = result.items[0]!;
    s.header('Cache-Control', 'no-store').header('ETag', `"v${row.version_no}"`);
    return success(r, row);
  }

  @Post()
  @RequirePermission('admin.stock_location.create')
  async create(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.create(r.actor, key, body);
    s.code(201).header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }

  @Patch(':id')
  @RequirePermission('admin.stock_location.update')
  async update(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.update(r.actor, id, key, parseExpectedVersion(r), body);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('admin.stock_location.deactivate')
  async deactivate(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.deactivate(r.actor, id, key, parseExpectedVersion(r), body);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
}
