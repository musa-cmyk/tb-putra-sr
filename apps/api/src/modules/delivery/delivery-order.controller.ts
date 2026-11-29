import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryOrderService } from './delivery-order.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// DLV-02b: surat jalan. Scope (branch + source warehouse) is enforced in the service.
@Controller()
@RequireCompanyContext({ allowBranchScope: true })
export class DeliveryOrderController {
  constructor(private readonly service: DeliveryOrderService) {}

  @Get('sales-orders/:orderId/delivery-plan')
  @RequirePermission('delivery.order.create')
  async plan(
    @Req() req: AuthenticatedRequest,
    @Param('orderId') orderId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.plan(req.actor, orderId));
  }

  @Get('delivery-orders/:deliveryId/document')
  @RequirePermission('delivery.order.read')
  async document(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.document(req.actor, id));
  }

  @Post('delivery-orders')
  @HttpCode(201)
  @RequirePermission('delivery.order.create')
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.create(req.actor, idempotencyKey(req), body));
  }

  @Post('delivery-orders/:deliveryId/cancel')
  @HttpCode(200)
  @RequirePermission('delivery.order.update')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.cancel(req.actor, idempotencyKey(req), id, body));
  }

  // DLV-02c: print or reprint the surat jalan (A5); every copy is recorded.
  @Post('delivery-orders/:deliveryId/prints')
  @HttpCode(201)
  @RequirePermission('delivery.order.print')
  async print(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.print(req.actor, idempotencyKey(req), id, body));
  }
}
