import { Body, Controller, Headers, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { BankCreateService } from './bank-create.service.js';

// PAY-NC-01a (NC-02): Lock API `POST /banks`; company or one-branch account (scope checked in the service).
@Controller('banks')
@RequireCompanyContext({ allowBranchScope: true })
export class BankCreateController {
  constructor(private readonly service: BankCreateService) {}

  @Post()
  @RequirePermission('master.bank.create')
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
