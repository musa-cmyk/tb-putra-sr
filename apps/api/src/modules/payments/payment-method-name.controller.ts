import { Body, Controller, Headers, Param, Patch, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { PaymentMethodNameService } from './payment-method-name.service.js';
@Controller('payment-methods')
@RequireCompanyContext()
export class PaymentMethodNameController {
  constructor(private readonly service: PaymentMethodNameService) {}
  @Patch(':methodId')
  @RequirePermission('master.payment_method.update')
  async update(
    @Req() r: AuthenticatedRequest,
    @Param('methodId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    z.string()
      .regex(/^"v[1-9]\d*"$/)
      .parse(r.headers['if-match']);
    const result = await this.service.update(r.actor, id, key, parseExpectedVersion(r), body);
    reply.header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
}
