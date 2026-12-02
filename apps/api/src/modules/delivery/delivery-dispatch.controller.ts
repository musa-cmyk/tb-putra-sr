import { Body, Controller, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryDispatchService } from './delivery-dispatch.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// DLV-05/06/07: assign driver, mark READY, dispatch. Scope is enforced in the service.
@Controller('delivery-orders/:deliveryId')
@RequireCompanyContext({ allowBranchScope: true })
export class DeliveryDispatchController {
  constructor(private readonly service: DeliveryDispatchService) {}

  @Post('assign')
  @HttpCode(200)
  @RequirePermission('delivery.assign')
  async assign(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.assign(req.actor, idempotencyKey(req), id, body));
  }

  @Post('ready')
  @HttpCode(200)
  @RequirePermission('delivery.prepare')
  async ready(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.ready(req.actor, idempotencyKey(req), id, body));
  }

  @Post('dispatch')
  @HttpCode(200)
  @RequirePermission('delivery.dispatch')
  async dispatch(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.dispatch(req.actor, idempotencyKey(req), id, body));
  }
}
