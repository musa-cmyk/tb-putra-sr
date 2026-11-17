import { Body, Controller, Headers, Post, Req, Res, UseGuards } from '@nestjs/common';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { CashSessionOpenService } from './cash-session-open.service.js';

@UseGuards(SalesRuntimeGuard)
@Controller('cash-sessions')
@RequireCompanyContext({ allowBranchScope: true })
export class CashSessionOpenController {
  constructor(private readonly service: CashSessionOpenService) {}
  @Post()
  @RequirePermission('cash.session.open')
  async open(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const receipt = await this.service.open(request.actor, key, body);
    reply.code(201).header('Cache-Control', 'no-store').header('ETag', `"v${receipt.version_no}"`);
    return success(request, receipt);
  }
}
