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
import { CustomerDepositWithdrawalService } from './customer-deposit-withdrawal.service.js';

// DEP-01 / PAY-09: customer deposit balance and top-ups at the counter; DEP-02 pay with deposit;
// DEP-03 withdrawals (Pemeriksa approval, then paid once).
@Controller('customers')
@RequireCompanyContext({ allowBranchScope: true })
export class CustomerDepositController {
  constructor(
    private readonly service: CustomerDepositService,
    private readonly withdrawals: CustomerDepositWithdrawalService,
  ) {}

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

  @Get(':customerId/deposits/withdrawals')
  @RequirePermission('finance.deposit.read')
  async withdrawalList(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.withdrawals.list(req.actor, id));
  }

  @Post(':customerId/deposits/withdrawals')
  @HttpCode(201)
  @RequirePermission('finance.deposit.withdraw')
  async withdrawalRequest(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('customerId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.withdrawals.request(req.actor, key, id, body));
  }

  // Paying out cash runs behind the sales runtime guard, like other cash writers.
  @UseGuards(SalesRuntimeGuard)
  @Post('deposits/withdrawals/:withdrawalId/pay')
  @HttpCode(200)
  @RequirePermission('finance.deposit.withdraw')
  async withdrawalPay(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('withdrawalId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.withdrawals.pay(req.actor, key, id, body));
  }

  @Post('deposits/withdrawals/:withdrawalId/cancel')
  @HttpCode(200)
  @RequirePermission('finance.deposit.withdraw')
  async withdrawalCancel(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('withdrawalId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.withdrawals.cancel(req.actor, key, id, body));
  }
}
