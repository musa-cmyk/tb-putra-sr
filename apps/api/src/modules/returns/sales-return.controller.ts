import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { SalesReturnService } from './sales-return.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// RET-01 search, RET-02 create (Lock API). Approval (RET-03) goes through the F0-B approval
// actions (CTL-03). Branch scope is enforced in the service.
@Controller('sales-returns')
@RequireCompanyContext({ allowBranchScope: true })
export class SalesReturnController {
  constructor(private readonly service: SalesReturnService) {}

  @Get()
  @RequirePermission('return.sales.read')
  async list(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor));
  }

  @Get('eligibility')
  @RequirePermission('return.sales.create')
  async eligibility(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.eligibility(req.actor, query));
  }

  @Get(':returnId')
  @RequirePermission('return.sales.read')
  async get(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.get(req.actor, id));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('return.sales.create')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.create(req.actor, idempotencyKey(req), body));
  }
}
