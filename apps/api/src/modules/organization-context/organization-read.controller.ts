import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import {
  OrganizationReadService,
  organizationPageSchema,
  type OrganizationKind,
} from './organization-read.service.js';

abstract class OrganizationReadBase {
  protected abstract readonly kind: OrganizationKind;
  constructor(protected readonly service: OrganizationReadService) {}
  protected async page(req: AuthenticatedRequest, query: unknown, reply: FastifyReply) {
    const result = await this.service.read(
      req.actor,
      this.kind,
      organizationPageSchema.parse(query),
    );
    reply.header('Cache-Control', 'no-store');
    return success(req, result.items, {
      next_cursor: result.next,
      page_size: result.items.length,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
  protected async item(req: AuthenticatedRequest, id: string, reply: FastifyReply) {
    const result = await this.service.read(
      req.actor,
      this.kind,
      { page_size: 1 },
      z.string().uuid().parse(id),
    );
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.items[0]!.version_no}"`);
    return success(req, result.items[0]!, {
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
}

@Controller('branches')
@RequireCompanyContext()
export class BranchReadController extends OrganizationReadBase {
  protected readonly kind = 'branch' as const;
  constructor(service: OrganizationReadService) {
    super(service);
  }
  @Get() @RequirePermission('admin.branch.read') list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.page(r, q, s);
  }
  @Get(':id') @RequirePermission('admin.branch.read') detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.item(r, id, s);
  }
}
@Controller('warehouses')
@RequireCompanyContext()
export class WarehouseReadController extends OrganizationReadBase {
  protected readonly kind = 'warehouse' as const;
  constructor(service: OrganizationReadService) {
    super(service);
  }
  @Get() @RequirePermission('admin.warehouse.read') list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.page(r, q, s);
  }
  @Get(':id') @RequirePermission('admin.warehouse.read') detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.item(r, id, s);
  }
}
@Controller('counters')
@RequireCompanyContext()
export class CounterReadController extends OrganizationReadBase {
  protected readonly kind = 'counter' as const;
  constructor(service: OrganizationReadService) {
    super(service);
  }
  @Get() @RequirePermission('admin.counter.read') list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.page(r, q, s);
  }
  @Get(':id') @RequirePermission('admin.counter.read') detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.item(r, id, s);
  }
}
