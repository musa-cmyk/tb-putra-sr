import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { PaymentReceiptCancelService } from './payment-receipt-cancel.service.js';

// SIP-06: cancel an unposted draft receipt so the drawer can close.
@UseGuards(SalesRuntimeGuard)
@Controller('payment-receipts')
@RequireCompanyContext({ allowBranchScope: true })
export class PaymentReceiptCancelController {
  constructor(private readonly service: PaymentReceiptCancelService) {}
  @Get('cancel-reasons')
  @RequirePermission('payment.receipt.cancel')
  async reasons(@Req() r: AuthenticatedRequest, @Res({ passthrough: true }) s: FastifyReply) {
    s.header('Cache-Control', 'no-store');
    return success(r, await this.service.reasons(r.actor));
  }
  @Post(':receiptId/cancel')
  @HttpCode(200)
  @RequirePermission('payment.receipt.cancel')
  async cancel(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('receiptId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = (await this.service.cancel(r.actor, key, id, body)) as { version_no: number };
    s.header('Cache-Control', 'no-store').header('ETag', `"v${value.version_no}"`);
    return success(r, value);
  }
}
