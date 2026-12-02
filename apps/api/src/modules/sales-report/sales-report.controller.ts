import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { SalesSummaryService } from './sales-summary.service.js';

// RPT-SALES-01: read-only sales summary preview for RPT-01 (report.read + sales.order.read).
@Controller()
@RequireCompanyContext()
export class SalesReportController {
  constructor(private readonly service: SalesSummaryService) {}

  @Get('reports/sales-summary')
  @RequirePermission('report.read')
  async summary(
    @Req() req: AuthenticatedRequest,
    @Query() query: Record<string, string>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.summary(req.actor, query));
  }
}
