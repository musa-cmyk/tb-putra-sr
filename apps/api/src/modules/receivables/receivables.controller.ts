import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { ReceivableAgingService } from './receivable-aging.service.js';

// CRD-01c: Lock API PAY-07 and PAY-08 (finance.receivable.read), REC-01 /finance/receivables.
@Controller()
@RequireCompanyContext()
export class ReceivablesController {
  constructor(private readonly service: ReceivableAgingService) {}

  @Get('receivables')
  @RequirePermission('finance.receivable.read')
  async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, string>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor, query));
  }

  @Get('customers/:customerId/receivable-ledger')
  @RequirePermission('finance.receivable.read')
  async ledger(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') customerId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.ledger(req.actor, customerId));
  }
}
