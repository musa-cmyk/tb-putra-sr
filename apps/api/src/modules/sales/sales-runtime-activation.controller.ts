import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import {
  SalesRuntimeActivationService,
  SALES_RUNTIME_CONFIGURE,
} from './sales-runtime-activation.service.js';

const activation = z
  .object({ target_active: z.boolean(), reason: z.string().trim().min(1).max(1000) })
  .strict();

// SIP-05a: draft + F0-B request; the approval itself goes through the canonical approval actions.
@Controller('sales-runtime-activations')
export class SalesRuntimeActivationController {
  constructor(
    @Inject(SalesRuntimeActivationService) readonly service: SalesRuntimeActivationService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
  ) {}
  private company(req: AuthenticatedRequest) {
    if (req.headers['x-company-id'] !== req.actor.companyId)
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Konteks company tidak sesuai.');
  }
  private key(req: AuthenticatedRequest) {
    const v = req.headers['idempotency-key'];
    if (typeof v !== 'string' || !v.trim())
      throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Kunci idempotensi wajib.');
    return v;
  }
  private headers(reply: FastifyReply, version: number) {
    reply.header('Cache-Control', 'no-store');
    reply.header('ETag', `"v${version}"`);
  }
  @Post()
  @RequirePermission(SALES_RUNTIME_CONFIGURE)
  async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    this.company(req);
    const row = await this.service.create(req.actor, this.key(req), body);
    this.headers(reply, row.version_no);
    return success(req, row);
  }
  @Get()
  @RequirePermission(SALES_RUNTIME_CONFIGURE)
  async list(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    this.company(req);
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor));
  }
  @Get(':id')
  @RequirePermission(SALES_RUNTIME_CONFIGURE)
  async read(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    this.company(req);
    const row = await this.service.db.transaction().execute(async (trx) => {
      await this.service.authorizeManager(trx, req.actor);
      return this.service.row(trx, req.actor, id);
    });
    this.headers(reply, row.version_no);
    return success(req, row);
  }
  @Post(':id/activation-requests')
  @HttpCode(201)
  @RequirePermission(SALES_RUNTIME_CONFIGURE)
  async propose(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    this.company(req);
    if (
      typeof req.headers['if-match'] !== 'string' ||
      !/^"v[1-9]\d*"$/.test(req.headers['if-match'])
    )
      throw AppError.validation(
        'If-Match',
        'CURRENT_VERSION_REQUIRED',
        'Versi aktivasi terbaru wajib.',
      );
    const input = activation.parse(body),
      row = await this.service.propose(
        req.actor,
        this.key(req),
        id,
        parseExpectedVersion(req),
        input.target_active,
        input.reason,
        this.requests,
      );
    reply.header('Cache-Control', 'no-store');
    return success(req, row);
  }
}
