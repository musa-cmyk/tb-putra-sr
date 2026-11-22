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
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { CustomerCreditService } from './customer-credit.service.js';

// CRD-01a: Lock API customer-credit-profiles (GET/POST, GET/PATCH {id}, POST {id}/deactivate).
@Controller('customer-credit-profiles')
@RequireCompanyContext({ allowBranchScope: true })
export class CustomerCreditController {
  constructor(private readonly service: CustomerCreditService) {}

  private version(req: AuthenticatedRequest, body: unknown) {
    const value =
      body && typeof body === 'object' && 'expected_version' in body
        ? Number((body as { expected_version: unknown }).expected_version)
        : NaN;
    if (parseExpectedVersion(req, value) !== value)
      throw AppError.validation(
        'expected_version',
        'VERSION_HEADER_MISMATCH',
        'Header and body version must agree',
      );
  }

  @Get()
  @RequirePermission('finance.customer_credit.read')
  async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, string>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor, query));
  }

  @Post()
  @RequirePermission('finance.customer_credit.create')
  async create(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.create(req.actor, key, body);
    reply.code(201).header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }

  @Get(':profileId')
  @RequirePermission('finance.customer_credit.read')
  async read(
    @Req() req: AuthenticatedRequest,
    @Param('profileId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.service.read(req.actor, id);
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }

  @Patch(':profileId')
  @RequirePermission('finance.customer_credit.update')
  async update(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('profileId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    this.version(req, body);
    const result = await this.service.update(req.actor, key, id, body);
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }

  @Post(':profileId/deactivate')
  @HttpCode(200)
  @RequirePermission('finance.customer_credit.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('profileId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    this.version(req, body);
    const result = await this.service.deactivate(req.actor, key, id, body);
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }
}
