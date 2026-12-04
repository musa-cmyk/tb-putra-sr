import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { SalesReturnService } from './sales-return.service.js';
import { SalesReturnReceiveService } from './sales-return-receive.service.js';
import { SalesReturnSettleService } from './sales-return-settle.service.js';
import { SalesReturnRefundService } from './sales-return-refund.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// RET-01 search, RET-02 create, RET-04/05 receive and sort, RET-06 settle (Lock API; Owner decision 2026-12-03).
// Approval (RET-03) goes through the F0-B approval actions (CTL-03). Scope is enforced in the
// services.
@Controller('sales-returns')
@RequireCompanyContext({ allowBranchScope: true })
export class SalesReturnController {
  constructor(
    private readonly service: SalesReturnService,
    private readonly receipts: SalesReturnReceiveService,
    private readonly settlements: SalesReturnSettleService,
    private readonly refunds: SalesReturnRefundService,
  ) {}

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

  @Post(':returnId/receive')
  @HttpCode(200)
  @RequirePermission('return.sales.receive')
  async receive(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.receipts.receive(req.actor, idempotencyKey(req), id, body));
  }

  @Get(':returnId/settlement')
  @RequirePermission('return.sales.settle')
  async settlement(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.settlements.preview(req.actor, id));
  }

  @Post(':returnId/settle')
  @HttpCode(200)
  @RequirePermission('return.sales.settle')
  async settle(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.settlements.settle(req.actor, idempotencyKey(req), id, body));
  }

  @Post(':returnId/cancel')
  @HttpCode(200)
  @RequirePermission('return.sales.create')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.cancel(req.actor, idempotencyKey(req), id, body));
  }

  @Post(':returnId/refund-transfer-request')
  @HttpCode(201)
  @RequirePermission('return.sales.settle')
  async requestTransfer(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.refunds.request(req.actor, idempotencyKey(req), id, body));
  }

  /** RFD-01: the Owner/Finance opens the same preview before recording a transfer refund. */
  @Get(':returnId/refund-transfer')
  @RequirePermission('return.sales.refund_transfer')
  async transferPreview(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.settlements.preview(req.actor, id));
  }

  @Post(':returnId/refund-transfer')
  @HttpCode(200)
  @RequirePermission('return.sales.refund_transfer')
  async payTransfer(
    @Req() req: AuthenticatedRequest,
    @Param('returnId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.refunds.pay(req.actor, idempotencyKey(req), id, body));
  }
}
