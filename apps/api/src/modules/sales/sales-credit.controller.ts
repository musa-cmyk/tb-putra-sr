import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesCreditService } from './sales-credit.service.js';

// CRD-01b: credit check before posting a credit sale, and the over-limit / overdue override
// request (202; the Pemeriksa approves through F0-B, BR-03.09/03.11).
@Controller('sales-orders')
export class SalesCreditController {
  constructor(@Inject(SalesCreditService) readonly service: SalesCreditService) {}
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
  @Get(':orderId/credit-check')
  @RequirePermission('sales.order.post')
  async creditCheck(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
  ) {
    const data = await this.service.check(req.actor, id, this.context(req).pos);
    reply.header('Cache-Control', 'no-store');
    return success(req, data);
  }
  @Post(':orderId/credit-override')
  @HttpCode(202)
  @RequirePermission('sales.order.credit_override')
  async override(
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
