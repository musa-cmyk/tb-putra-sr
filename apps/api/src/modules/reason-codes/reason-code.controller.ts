import { Body, Controller, Get, Headers, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { ReasonCodeService, reasonPageSchema } from './reason-code.service.js';
import { ReasonCodeWriterService } from './reason-code-writer.service.js';
import { ReasonCodeProposalService } from './reason-code-proposal.service.js';

@Controller('reason-codes')
@RequireCompanyContext()
export class ReasonCodeController {
  constructor(
    private readonly service: ReasonCodeService,
    private readonly writer: ReasonCodeWriterService,
    private readonly proposals: ReasonCodeProposalService,
  ) {}
  @Post('creation-requests')
  @RequirePermission('admin.reason_code.create')
  async propose(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const result = await this.proposals.propose(r.actor, key, body);
    response
      .code(201)
      .header('Cache-Control', 'no-store')
      .header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
  @Post()
  @RequirePermission('admin.reason_code.create')
  async create(
    @Req() r: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const result = await this.writer.create(r.actor, key, body);
    response
      .code(201)
      .header('Cache-Control', 'no-store')
      .header('ETag', `"v${result.version_no}"`);
    return success(r, result);
  }
  @Get()
  @RequirePermission('admin.reason_code.read')
  async list(
    @Req() r: AuthenticatedRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const result = await this.service.read(r.actor, reasonPageSchema.parse(query));
    response.header('Cache-Control', 'no-store');
    return success(r, result.items, {
      next_cursor: result.next,
      page_size: result.items.length,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
  @Get(':id')
  @RequirePermission('admin.reason_code.read')
  async detail(
    @Req() r: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: FastifyReply,
  ) {
    const result = await this.service.read(r.actor, { limit: 1 }, id);
    response
      .header('Cache-Control', 'no-store')
      .header('ETag', `"v${result.items[0]!.version_no}"`);
    return success(r, result.items[0]!, {
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT',
    });
  }
}
