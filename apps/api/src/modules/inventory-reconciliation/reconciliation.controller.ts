import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { InventoryReconciliationService } from './reconciliation.service.js';

// This controller is only declared in the unimported, execution-disabled slice.
@Controller('reconciliation-runs')
@RequireCompanyContext()
export class InventoryReconciliationController {
  constructor(readonly service: InventoryReconciliationService) {}
  @Post()
  @HttpCode(202)
  @RequirePermission('reconciliation.run')
  async request(
    @Req() req: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(req, await this.service.request(req.actor, key, body));
  }
  @Get(':id')
  @RequirePermission('reconciliation.read')
  async read(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Query() query: unknown) {
    return success(req, await this.service.read(req.actor, id, query));
  }
}
