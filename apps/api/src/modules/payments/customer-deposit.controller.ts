import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import { CustomerDepositService } from './customer-deposit.service.js';

// DEP-01 / PAY-09: customer deposit balance and top-ups at the counter.
@Controller('customers')
@RequireCompanyContext({ allowBranchScope: true })
export class CustomerDepositController {
  constructor(private readonly service: CustomerDepositService) {}

  @Get(':customerId/deposits')
  @RequirePermission('finance.deposit.read')
  async read(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.read(req.actor, id));
  }

  // Cash writers run only behind the sales runtime guard, like cashier payments.
  @UseGuards(SalesRuntimeGuard)
  @Post(':customerId/deposits/topups')
  @HttpCode(201)
  @RequirePermission('finance.deposit.topup')
  async topup(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('customerId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.topup(req.actor, key, id, body));
  }

  @Post(':customerId/deposits/applications')
  @HttpCode(201)
  @RequirePermission('finance.deposit.apply')
  async apply(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('customerId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.apply(req.actor, key, id, body));
  }
}
