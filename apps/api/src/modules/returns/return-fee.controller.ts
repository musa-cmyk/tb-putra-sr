import { Body, Controller, Get, Headers, Put, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { ReturnFeeService } from './return-fee.service.js';

// FEE-01: restocking fee rates for sales returns.
@Controller('return-fee-settings')
@RequireCompanyContext({ allowBranchScope: true })
export class ReturnFeeController {
  constructor(private readonly service: ReturnFeeService) {}

  @Get()
  @RequirePermission('return.sales.read')
  async read(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.read(req.actor));
  }

  @Put()
  @RequirePermission('master.return_fee.manage')
  async save(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.save(req.actor, key, body));
  }
}
