import { Body, Controller, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesPostService } from './sales-post.service.js';

// SAL-07 / CMD-03 (Lock API): POST /sales-orders/{orderId}/post — pickup sale only (SIP-A).
@Controller('sales-orders')
export class SalesPostController {
  constructor(@Inject(SalesPostService) readonly service: SalesPostService) {}
  @Post(':orderId/post')
  @HttpCode(200)
  @RequirePermission('sales.order.post')
  async post(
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
        throw AppError.validation(name, 'REQUIRED', 'Header posting wajib.');
      return value;
    };
    const data = await this.service.post(req.actor, header('idempotency-key'), id, body, {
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
