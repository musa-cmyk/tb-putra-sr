import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesCancelService } from './sales-cancel.service.js';

@Controller('sales-orders')
export class SalesCancelController {
  constructor(@Inject(SalesCancelService) readonly service: SalesCancelService) {}
  @Get(':orderId/cancellation-context')
  @RequirePermission('sales.order.cancel')
  async context(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
  ) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const header = (name: string) => {
      const v = req.headers[name];
      if (typeof v !== 'string')
        throw AppError.validation(name, 'REQUIRED', 'Header pembatalan wajib.');
      return v;
    };
    const data = await this.service.context(req.actor, id, {
      branch_id: header('x-branch-id'),
      warehouse_id: header('x-warehouse-id'),
      counter_id: header('x-counter-id'),
    });
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
  @Post(':orderId/cancel')
  @HttpCode(200)
  @RequirePermission('sales.order.cancel')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Body() body: unknown,
  ) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const header = (name: string) => {
      const value = req.headers[name];
      if (typeof value !== 'string')
        throw AppError.validation(name, 'REQUIRED', 'Header pembatalan wajib.');
      return value;
    };
    const data = await this.service.cancel(req.actor, header('idempotency-key'), id, body, {
      branch_id: header('x-branch-id'),
      warehouse_id: header('x-warehouse-id'),
      counter_id: header('x-counter-id'),
    });
    reply.header('Cache-Control', 'no-store');
    if (
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      typeof data.version_no === 'number'
    )
      reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
}
