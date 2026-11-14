import { Body, Controller, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { PaymentConfigurationProposalService } from './payment-configuration-proposal.service.js';
@Controller()
@RequireCompanyContext()
export class PaymentConfigurationController {
  constructor(private readonly service: PaymentConfigurationProposalService) {}
  @Post('document-sequences/creation-requests')
  @RequirePermission('admin.document_sequence.create')
  async sequence(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.proposeSequence(r.actor, key, body);
    s.code(201).header('Cache-Control', 'no-store');
    return success(r, value);
  }
  @Post('payment-methods/:methodId/contexts/creation-requests')
  @RequirePermission('master.payment_method.update')
  async context(
    @Req() r: AuthenticatedRequest,
    @Param('methodId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.proposeContext(r.actor, key, id, body);
    s.code(201).header('Cache-Control', 'no-store');
    return success(r, value);
  }
}
