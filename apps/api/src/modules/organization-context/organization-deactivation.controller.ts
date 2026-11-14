import { Body, Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import type { OrganizationKind } from './organization-read.service.js';
import { OrganizationDeactivationService } from './organization-deactivation.service.js';
@Controller()
@RequireCompanyContext()
export class OrganizationDeactivationController {
  constructor(private readonly service: OrganizationDeactivationService) {}
  private async propose(
    r: AuthenticatedRequest,
    kind: OrganizationKind,
    id: string,
    key: string,
    body: unknown,
    s: FastifyReply,
  ) {
    z.string()
      .regex(/^"v[1-9]\d*"$/)
      .parse(r.headers['if-match']);
    const result = await this.service.propose(
      r.actor,
      kind,
      id,
      key,
      parseExpectedVersion(r),
      body,
    );
    s.code(201).header('Cache-Control', 'no-store').header('ETag', '"v1"');
    return success(r, result);
  }
  @Post('branches/:id/deactivate') @RequirePermission('admin.branch.deactivate') branch(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'branch', id, key, b, s);
  }
  @Post('warehouses/:id/deactivate') @RequirePermission('admin.warehouse.deactivate') warehouse(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'warehouse', id, key, b, s);
  }
  @Post('counters/:id/deactivate') @RequirePermission('admin.counter.deactivate') counter(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.propose(r, 'counter', id, key, b, s);
  }
}
