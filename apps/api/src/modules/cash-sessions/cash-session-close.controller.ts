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
import { sql } from 'kysely';
import { Inject } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { SalesRuntimeGuard } from '../sales/sales-runtime.guard.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  CashSessionCloseService,
  CASH_VARIANCE_REASON_MODULE,
} from './cash-session-close.service.js';

// CMD-13: POST /cash-sessions/{sessionId}/close.
@UseGuards(SalesRuntimeGuard)
@Controller('cash-sessions')
@RequireCompanyContext({ allowBranchScope: true })
export class CashSessionCloseController {
  constructor(
    private readonly service: CashSessionCloseService,
    @Inject(DATABASE) private readonly db: Database,
  ) {}
  @Get('closing-reasons')
  @RequirePermission('cash.session.close')
  async reasons(@Req() r: AuthenticatedRequest, @Res({ passthrough: true }) s: FastifyReply) {
    const rows = (
      await sql<{
        id: string;
        name: string;
        requires_note: boolean;
      }>`SELECT id,name,requires_note FROM reason_codes WHERE company_id=${r.actor.companyId}
        AND module=${CASH_VARIANCE_REASON_MODULE} AND active AND deleted_at IS NULL ORDER BY name,id`.execute(
        this.db,
      )
    ).rows;
    s.header('Cache-Control', 'no-store');
    return success(r, rows);
  }
  @Post(':sessionId/close')
  @HttpCode(200)
  @RequirePermission('cash.session.close')
  async close(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Param('sessionId') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) s: FastifyReply,
  ) {
    const value = await this.service.close(r.actor, key, id, body);
    s.header('Cache-Control', 'no-store').header('ETag', `"v${value.version_no}"`);
    return success(r, value);
  }
}
