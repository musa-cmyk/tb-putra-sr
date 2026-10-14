import { Body, Controller, Inject, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { SalesDraftWriteService } from './sales-draft-write.service.js';

@Controller('sales-orders')
export class SalesDraftController {
  constructor(@Inject(SalesDraftWriteService) readonly service: SalesDraftWriteService) {}
  private context(req: AuthenticatedRequest) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
    const header = (name: string) => {
      const value = req.headers[name];
      if (typeof value !== 'string')
        throw AppError.validation(name, 'REQUIRED', 'Konteks POS wajib.');
      return value;
    };
    return {
      branch_id: header('x-branch-id'),
      warehouse_id: header('x-warehouse-id'),
      counter_id: header('x-counter-id'),
    };
  }
  private key(req: AuthenticatedRequest) {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string')
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Kunci idempotensi wajib.');
    return key;
  }
  @Post()
  @RequirePermission('sales.order.create')
  async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    const data = await this.service.create(req.actor, this.key(req), body, this.context(req));
    reply.header('Cache-Control', 'no-store');
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
  @Patch(':orderId')
  @RequirePermission('sales.order.update')
  async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Body() body: unknown,
  ) {
    if (
      typeof req.headers['if-match'] !== 'string' ||
      !/^"v[1-9]\d*"$/.test(req.headers['if-match'])
    )
      throw AppError.validation('If-Match', 'CURRENT_VERSION_REQUIRED', 'ETag draf terbaru wajib.');
    const data = await this.service.update(
      req.actor,
      this.key(req),
      id,
      parseExpectedVersion(req),
      body,
      this.context(req),
    );
    reply.header('Cache-Control', 'no-store');
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
}
