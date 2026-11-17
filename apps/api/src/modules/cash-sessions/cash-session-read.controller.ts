import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { CashSessionReadService } from './cash-session-read.service.js';

@Controller('cash-sessions')
@RequireCompanyContext({ allowBranchScope: true })
export class CashSessionReadController {
  constructor(private readonly service: CashSessionReadService) {}
  @Get()
  @RequirePermission('cash.session.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.read(r.actor, q);
    s.header('Cache-Control', 'no-store');
    const envelope = success(r, value.items, {
      next_cursor: value.next,
      page_size: value.items.length,
      data_as_of: value.dataAsOf,
      freshness_status: 'CURRENT',
    });
    return {
      ...envelope,
      meta: {
        ...envelope.meta,
        coverage: value.coverage,
        reconciliation_status: value.reconciliationStatus,
      },
    };
  }
  @Get(':sessionId')
  @RequirePermission('cash.session.read')
  async detail(
    @Req() r: AuthenticatedRequest,
    @Param('sessionId') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.read(r.actor, { page_size: 1 }, id);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${value.items[0]!.version_no}"`);
    const envelope = success(r, value.items[0]!, {
      data_as_of: value.dataAsOf,
      freshness_status: 'CURRENT',
    });
    return {
      ...envelope,
      meta: {
        ...envelope.meta,
        coverage: value.coverage,
        reconciliation_status: value.reconciliationStatus,
      },
    };
  }
}
