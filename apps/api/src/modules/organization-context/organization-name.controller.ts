import { Body, Controller, Headers, Param, Patch, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import type { OrganizationKind } from './organization-read.service.js';
import { OrganizationNameService } from './organization-name.service.js';

@Controller()
@RequireCompanyContext()
export class OrganizationNameController {
  constructor(private readonly service: OrganizationNameService) {}
  private async update(
    r: AuthenticatedRequest,
    kind: OrganizationKind,
    id: string,
    key: string,
    body: unknown,
    reply: FastifyReply,
  ) {
    z.string()
      .regex(/^"v[1-9]\d*"$/)
      .parse(r.headers['if-match']);
    const value = await this.service.update(r.actor, kind, id, key, parseExpectedVersion(r), body);
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${value.version_no}"`);
    return success(r, value);
  }
  @Patch('branches/:id') @RequirePermission('admin.branch.update') branch(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.update(r, 'branch', id, key, b, s);
  }
  @Patch('warehouses/:id') @RequirePermission('admin.warehouse.update') warehouse(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.update(r, 'warehouse', id, key, b, s);
  }
  @Patch('counters/:id') @RequirePermission('admin.counter.update') counter(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() b: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    return this.update(r, 'counter', id, key, b, s);
  }
}
