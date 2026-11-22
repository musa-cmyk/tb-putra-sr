import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesReceiptPrintService } from './sales-receipt-print.service.js';

// PRINT-01: POST /sales-orders/{orderId}/receipt-prints — print or reprint a posted sale.
@Controller('sales-orders')
export class SalesReceiptPrintController {
  constructor(@Inject(SalesReceiptPrintService) readonly service: SalesReceiptPrintService) {}
  @Post(':orderId/receipt-prints')
  @HttpCode(201)
  @RequirePermission('sales.invoice.print')
  async print(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Body() body: unknown,
  ) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string') throw AppError.validation('idempotency-key', 'REQUIRED', 'Wajib.');
    const data = await this.service.print(req.actor, id, key, body);
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
}
