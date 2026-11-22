import { Body, Controller, Get, Headers, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { CashPaymentDraftService } from './cash-payment-draft.service.js';
import { isNonCashCreateBody, NonCashPaymentService } from './noncash-payment.service.js';
@UseGuards(SalesRuntimeGuard)
@Controller('payment-receipts')
@RequireCompanyContext({ allowBranchScope: true })
export class CashPaymentDraftController {
  constructor(
    private readonly service: CashPaymentDraftService,
    private readonly noncash: NonCashPaymentService,
  ) {}
  @Post()
  @RequirePermission('payment.receipt.create')
  async create(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    // PAY-NC-01b: a body without cash tender amounts is a bank-transfer/QRIS receipt.
    const value = isNonCashCreateBody(body)
      ? await this.noncash.create(r.actor, key, body)
      : await this.service.create(r.actor, key, body);
    s.code(201).header('Cache-Control', 'no-store').header('ETag', `"v${value.version_no}"`);
    return success(r, value);
  }
  @Get(':receiptId')
  @RequirePermission('payment.receipt.read')
  async read(
    @Req() r: AuthenticatedRequest,
    @Param('receiptId') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = (await this.noncash.owns(r.actor, id))
      ? await this.noncash.read(r.actor, id)
      : await this.service.read(r.actor, id);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${value.version_no}"`);
    return success(r, value);
  }
}
