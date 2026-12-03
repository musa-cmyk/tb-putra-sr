import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DeliveryCompletionService } from './delivery-completion.service.js';

const idempotencyKey = (req: AuthenticatedRequest) => {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Header Idempotency-Key wajib.');
  return value;
};

// DLV-09: proof of delivery (photo upload, completion, photo read). Scope is enforced in the service.
@Controller('delivery-orders/:deliveryId')
@RequireCompanyContext({ allowBranchScope: true })
export class DeliveryCompletionController {
  constructor(private readonly service: DeliveryCompletionService) {}

  @Post('pod-photo')
  @HttpCode(201)
  @RequirePermission('delivery.complete')
  async uploadPhoto(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!Buffer.isBuffer(body) || req.headers['content-type'] !== 'application/octet-stream')
      throw AppError.validation('photo', 'RAW_BYTES_REQUIRED', 'Kirim foto sebagai berkas mentah.');
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.uploadPhoto(req.actor, idempotencyKey(req), id, body));
  }

  @Get('pod-photo')
  // Permission (delivery.order.read or delivery.complete) is checked in the service.
  async photo(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Res() reply: FastifyReply,
  ) {
    const image = await this.service.photo(req.actor, id);
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'inline')
      .type(image.mime)
      .send(image.bytes);
  }

  @Post('complete')
  @HttpCode(200)
  @RequirePermission('delivery.complete')
  async complete(
    @Req() req: AuthenticatedRequest,
    @Param('deliveryId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.complete(req.actor, idempotencyKey(req), id, body));
  }
}
