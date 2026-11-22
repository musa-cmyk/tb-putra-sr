import { Body, Controller, Headers, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { cashPaymentPostSchema } from './cash-payment-contract.js';
import { CashPaymentPostService } from './cash-payment-post.service.js';
import { NonCashPaymentService, noncashPostSchema } from './noncash-payment.service.js';
@UseGuards(SalesRuntimeGuard)
@Controller('payment-receipts')
@RequireCompanyContext({ allowBranchScope: true })
export class CashPaymentPostController {
  constructor(
    private readonly service: CashPaymentPostService,
    private readonly noncash: NonCashPaymentService,
  ) {}
  @Post(':receiptId/post')
  @RequirePermission('payment.receipt.post')
  async post(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('receiptId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    // PAY-NC-01b: a receipt created by the non-cash slice posts through its own writer.
    if (await this.noncash.owns(req.actor, id)) {
      const nc = noncashPostSchema.parse(body);
      if (parseExpectedVersion(req, nc.expected_version) !== nc.expected_version)
        throw AppError.validation(
          'expected_version',
          'VERSION_HEADER_MISMATCH',
          'Header and body version must agree',
        );
      const posted = await this.noncash.post(req.actor, key, id, nc);
      reply.code(200).header('Cache-Control', 'no-store').header('ETag', `"v${posted.version_no}"`);
      return success(req, posted);
    }
    const input = cashPaymentPostSchema.parse(body);
    if (parseExpectedVersion(req, input.expected_version) !== input.expected_version)
      throw AppError.validation(
        'expected_version',
        'VERSION_HEADER_MISMATCH',
        'Header and body version must agree',
      );
    const result = await this.service.post(req.actor, key, id, input);
    reply.code(200).header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(req, result);
  }
}
