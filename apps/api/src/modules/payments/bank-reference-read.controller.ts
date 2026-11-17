import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { BankReferenceReadService } from './bank-reference-read.service.js';
@Controller('banks')
@RequireCompanyContext({ allowBranchScope: true })
export class BankReferenceReadController {
  constructor(private readonly service: BankReferenceReadService) {}
  @Get()
  @RequirePermission('master.bank.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const v = await this.service.read(r.actor, q);
    s.header('Cache-Control', 'no-store');
    return success(r, v.items, {
      next_cursor: v.next,
      page_size: v.items.length,
      data_as_of: v.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
  @Get(':bankId')
  @RequirePermission('master.bank.read')
  async detail(
    @Req() r: AuthenticatedRequest,
    @Param('bankId') id: string,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const v = await this.service.read(r.actor, { page_size: 1 }, id);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${v.items[0]!.version_no}"`);
    return success(r, v.items[0]!, { data_as_of: v.dataAsOf, freshness_status: 'CURRENT' });
  }
}
