import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { CashReceiptListService } from './cash-receipt-list.service.js';
@Controller('payment-receipts')
@RequireCompanyContext({ allowBranchScope: true })
export class CashReceiptListController {
  constructor(private readonly service: CashReceiptListService) {}
  @Get()
  @RequirePermission('payment.receipt.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.list(r.actor, query);
    s.header('Cache-Control', 'no-store');
    const envelope = success(r, value.items, {
      next_cursor: value.next,
      page_size: value.items.length,
      data_as_of: value.dataAsOf,
      freshness_status: 'CURRENT',
    });
    return {
      ...envelope,
      meta: { ...envelope.meta, coverage: value.coverage, consistency: value.consistency },
    };
  }
}
