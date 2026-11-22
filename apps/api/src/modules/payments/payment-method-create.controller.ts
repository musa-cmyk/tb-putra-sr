import { Body, Controller, Headers, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { PaymentMethodCreateService } from './payment-method-create.service.js';

// SETUP-02 (DEMO-B3a): Lock API `POST /payment-methods`; a company-wide master, so company scope.
@Controller('payment-methods')
@RequireCompanyContext()
export class PaymentMethodCreateController {
  constructor(private readonly service: PaymentMethodCreateService) {}

  @Post()
  @RequirePermission('master.payment_method.create')
  async create(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const result = await this.service.create(r.actor, key, body);
    s.code(201).header('Cache-Control', 'no-store').header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
}
