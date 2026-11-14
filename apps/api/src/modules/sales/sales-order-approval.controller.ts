import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesOrderApprovalService } from './sales-order-approval.service.js';

@Controller('sales-orders')
export class SalesOrderApprovalController {
  constructor(@Inject(SalesOrderApprovalService) readonly service: SalesOrderApprovalService) {}
  @Post(':orderId/approval-recovery')
  @HttpCode(200)
  @RequirePermission('sales.order.read')
  async recover(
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
        throw AppError.validation(name, 'REQUIRED', 'Header pemulihan wajib.');
      return value;
    };
    const data = await this.service.recover(req.actor, header('idempotency-key'), id, body, {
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
