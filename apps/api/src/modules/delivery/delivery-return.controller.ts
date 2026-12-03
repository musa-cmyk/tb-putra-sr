import { Body, Controller, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryReturnService } from './delivery-return.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// DLV-08 failed attempt, DLV-10 return to warehouse, DLV-11 close. Scope is enforced in the service.
@Controller('delivery-orders/:deliveryId')
@RequireCompanyContext({ allowBranchScope: true })
export class DeliveryReturnController {
  constructor(private readonly service: DeliveryReturnService) {}

  @Post('attempts')
  @HttpCode(200)
  @RequirePermission('delivery.attempt.create')
  async fail(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.fail(req.actor, idempotencyKey(req), id, body));
  }

  @Post('return-to-warehouse')
  @HttpCode(200)
  @RequirePermission('delivery.return')
  async returnToWarehouse(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(
      req,
      await this.service.returnToWarehouse(req.actor, idempotencyKey(req), id, body),
    );
  }

  @Post('close')
  @HttpCode(200)
  @RequirePermission('delivery.close')
  async close(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.close(req.actor, idempotencyKey(req), id, body));
  }
}
