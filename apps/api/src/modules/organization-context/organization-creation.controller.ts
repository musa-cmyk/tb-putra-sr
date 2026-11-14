import { Body, Controller, Headers, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import type { OrganizationKind } from './organization-read.service.js';
import { OrganizationCreationService } from './organization-creation.service.js';

@Controller()
@RequireCompanyContext()
export class OrganizationCreationController {
  constructor(private readonly service: OrganizationCreationService) {}
  private async propose(
    r: AuthenticatedRequest,
    kind: OrganizationKind,
    key: string,
    body: unknown,
    response: FastifyReply,
  ) {
    const result = await this.service.propose(r.actor, kind, key, body);
    response.code(201).header('Cache-Control', 'no-store').header('ETag', '"v1"');
    return success(r, result);
  }
  @Post('branches') @RequirePermission('admin.branch.create') branch(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'branch', key, b, s);
  }
  @Post('warehouses') @RequirePermission('admin.warehouse.create') warehouse(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'warehouse', key, b, s);
  }
  @Post('counters') @RequirePermission('admin.counter.create') counter(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'counter', key, b, s);
  }
}
