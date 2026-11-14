import { Controller, Get, Inject, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesCustomerOptionsService } from './sales-customer-options.service.js';
@Controller('sales-orders')
export class SalesCustomerOptionsController {
  constructor(@Inject(SalesCustomerOptionsService) readonly service: SalesCustomerOptionsService) {}
  @Get(':orderId/customer-options')
  @RequirePermission('sales.order.update')
  async options(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Query() query: unknown,
  ) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const header = (name: string) => {
      const v = req.headers[name];
      if (typeof v !== 'string') throw AppError.validation(name, 'REQUIRED', 'Konteks POS wajib.');
      return v;
    };
    const data = await this.service.options(req.actor, id, query, {
      branch_id: header('x-branch-id'),
      warehouse_id: header('x-warehouse-id'),
      counter_id: header('x-counter-id'),
    });
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
}
