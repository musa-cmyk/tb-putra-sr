import { Body, Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { PaymentMethodNameProposalService } from './payment-method-name-proposal.service.js';
@Controller('payment-methods')
@RequireCompanyContext()
export class PaymentMethodNameProposalController {
  constructor(private readonly service: PaymentMethodNameProposalService) {}
  @Post(':methodId/name-correction-requests')
  @RequirePermission('master.payment_method.update')
  async propose(
    @Req() r: AuthenticatedRequest,
    @Param('methodId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    z.string()
      .regex(/^"v[1-9]\d*"$/)
      .parse(r.headers['if-match']);
    const value = await this.service.propose(r.actor, id, key, parseExpectedVersion(r), body);
    reply.header('Cache-Control', 'no-store');
    return success(r, value);
  }
}
