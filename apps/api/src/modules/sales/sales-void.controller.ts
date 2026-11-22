import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesVoidService } from './sales-void.service.js';

// VOID-01 / Lock API SAL-09. The request returns 202: the sale stays POSTED until the checker
// approves; activation happens in the F0-B approval action.
@Controller('sales-orders')
export class SalesVoidController {
  constructor(@Inject(SalesVoidService) readonly service: SalesVoidService) {}
  private context(req: AuthenticatedRequest) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const header = (name: string) => {
      const value = req.headers[name];
      if (typeof value !== 'string')
        throw AppError.validation(name, 'REQUIRED', 'Header konteks kasir wajib.');
      return value;
    };
    return {
      header,
      pos: {
        branch_id: header('x-branch-id'),
        warehouse_id: header('x-warehouse-id'),
        counter_id: header('x-counter-id'),
      },
    };
  }
  @Get(':orderId/void-context')
  @RequirePermission('sales.order.void')
  async voidContext(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
  ) {
    const data = await this.service.context(req.actor, id, this.context(req).pos);
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
  @Post(':orderId/void')
  @HttpCode(202)
  @RequirePermission('sales.order.void')
  async void(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Body() body: unknown,
  ) {
    const { header, pos } = this.context(req);
    const data = await this.service.request(req.actor, header('idempotency-key'), id, body, pos);
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
}
