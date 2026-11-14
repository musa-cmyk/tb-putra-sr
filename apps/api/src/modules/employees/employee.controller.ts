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
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { EmployeeService, employeePageSchema } from './employee.service.js';

@Controller('employees')
@RequireCompanyContext()
export class EmployeeController {
  constructor(private readonly service: EmployeeService) {}
  @Get()
  @RequirePermission('admin.employee.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.read(r.actor, employeePageSchema.parse(q));
    s.header('Cache-Control', 'no-store');
    return success(r, result.items, {
      next_cursor: result.next,
      page_size: result.items.length,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
  @Get(':id')
  @RequirePermission('admin.employee.read')
  async detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.read(r.actor, { limit: 1 }, z.string().uuid().parse(id));
    s.header('Cache-Control', 'no-store').header('ETag', `"v${result.items[0]!.version_no}"`);
    return success(r, result.items[0]!);
  }
  @Post()
  @RequirePermission('admin.employee.create')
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
  @RequirePermission('admin.employee.update')
  async update(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    z.string()
      .regex(/^"v[1-9]\d*"$/)
      .parse(r.headers['if-match']);
    const result = await this.service.updateMetadata(
      r.actor,
      id,
      key,
      parseExpectedVersion(r),
      body,
    );
    s.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
}
