import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import type { FastifyReply } from 'fastify';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { SalesManualPriceService, salesManualPriceInput } from './sales-manual-price.service.js';
import { SalesManualLimitService } from './sales-manual-limit.service.js';
import { SalesManualWorkspaceService } from './sales-manual-workspace.service.js';
import { parseSalesPosContext } from './sales-draft-authority.js';
import { SalesManualLimitReadService } from './sales-manual-limit-read.service.js';

const empty = z.object({}).strict();
const proposalBody = salesManualPriceInput.omit({ order_id: true, expected_order_version: true });
const activation = z
  .object({ target_active: z.boolean(), reason: z.string().trim().min(1).max(1000) })
  .strict();
function key(req: AuthenticatedRequest) {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Kunci idempotensi wajib.');
  return value;
}
function version(req: AuthenticatedRequest) {
  if (typeof req.headers['if-match'] !== 'string' || !/^"v[1-9]\d*"$/.test(req.headers['if-match']))
    throw AppError.validation('If-Match', 'CURRENT_VERSION_REQUIRED', 'Versi terbaru wajib.');
  return parseExpectedVersion(req);
}
function context(req: AuthenticatedRequest) {
  if (req.headers['x-company-id'] !== req.actor.companyId)
    throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks perusahaan tidak sesuai.');
  const header = (name: string) => {
    const value = req.headers[name];
    if (typeof value !== 'string')
      throw AppError.validation(name, 'REQUIRED', 'Konteks POS wajib.');
    return value;
  };
  return parseSalesPosContext({
    branch_id: header('x-branch-id'),
    warehouse_id: header('x-warehouse-id'),
    counter_id: header('x-counter-id'),
  });
}
function noStore(reply: FastifyReply) {
  reply.header('Cache-Control', 'no-store');
}

@Controller()
export class SalesManualController {
  constructor(
    @Inject(SalesManualPriceService) readonly manual: SalesManualPriceService,
    @Inject(SalesManualWorkspaceService) readonly workspace: SalesManualWorkspaceService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
  ) {}
  @Get('sales-orders/:orderId/manual-price-context')
  @RequirePermission('sales.price.override')
  async read(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
  ) {
    noStore(reply);
    const data = await this.workspace.context(req.actor, id, context(req));
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
  @Post('sales-orders/:orderId/manual-price-proposals')
  @RequirePermission('sales.price.override')
  async prepare(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('orderId') id: string,
    @Body() body: unknown,
  ) {
    noStore(reply);
    const data = await this.manual.prepare(
      req.actor,
      key(req),
      { ...proposalBody.parse(body), order_id: id, expected_order_version: version(req) },
      context(req),
    );
    reply.header('ETag', `"v${data.order_version}"`);
    return success(req, data);
  }
  @Post('sales-manual-price-proposals/:proposalId/apply')
  @HttpCode(200)
  @RequirePermission('sales.price.override')
  async apply(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('proposalId') id: string,
    @Body() body: unknown,
  ) {
    noStore(reply);
    empty.parse(body ?? {});
    await this.workspace.ownProposal(req.actor, id, context(req), version(req));
    const data = await this.manual.apply(req.actor, key(req), id);
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
  @Post('sales-manual-price-proposals/:proposalId/approval-requests')
  @RequirePermission('sales.price.override')
  async propose(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('proposalId') id: string,
    @Body() body: unknown,
  ) {
    noStore(reply);
    empty.parse(body ?? {});
    await this.workspace.ownProposal(req.actor, id, context(req), version(req));
    return success(req, await this.manual.requestApproval(req.actor, key(req), id, this.requests));
  }
}

@Controller('sales-manual-limits')
export class SalesManualLimitController {
  constructor(
    @Inject(SalesManualLimitService) readonly limits: SalesManualLimitService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
    @Inject(SalesManualLimitReadService) readonly reader: SalesManualLimitReadService,
  ) {}
  @Post()
  @RequirePermission('pricing.manual_limit.manage')
  async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    noStore(reply);
    const data = await this.limits.create(req.actor, key(req), body);
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
  @Get(':limitId')
  @RequirePermission('pricing.manual_limit.manage')
  async read(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('limitId') id: string,
  ) {
    noStore(reply);
    const data = await this.reader.detail(req.actor, id);
    reply.header('ETag', `"v${data.version_no}"`);
    return success(req, data);
  }
  @Post(':limitId/approval-requests')
  @RequirePermission('pricing.manual_limit.manage')
  async propose(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('limitId') id: string,
    @Body() body: unknown,
  ) {
    noStore(reply);
    const input = activation.parse(body);
    return success(
      req,
      await this.limits.propose(
        req.actor,
        key(req),
        id,
        version(req),
        input.target_active,
        input.reason,
        this.requests,
      ),
    );
  }
}
