import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequirePermission } from '../../common/decorators.js';
import { parseSalesPosContext } from './sales-draft-authority.js';
import { SalesFileService } from './sales-file.service.js';

const uuid = z.string().uuid();
const cap = z
  .object({
    until: z.coerce.number().int().positive(),
    signature: z.string().regex(/^[a-f0-9]{64}$/),
    approval_id: uuid.optional(),
  })
  .strict();
const approval = z.object({ approval_id: uuid.optional() }).strict();
function context(req: AuthenticatedRequest) {
  if (req.headers['x-company-id'] !== req.actor.companyId)
    throw new AppError(403, 'SCOPE_FORBIDDEN', 'Perusahaan tidak sesuai.');
  return parseSalesPosContext({
    branch_id: req.headers['x-branch-id'] as string,
    warehouse_id: req.headers['x-warehouse-id'] as string,
    counter_id: req.headers['x-counter-id'] as string,
  });
}
function key(req: AuthenticatedRequest) {
  const value = req.headers['idempotency-key'];
  if (typeof value !== 'string' || !value.trim())
    throw AppError.validation('Idempotency-Key', 'REQUIRED', 'Kunci idempotensi wajib.');
  return value;
}
function privateReply(reply: FastifyReply) {
  reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
}
@Controller()
export class SalesFileController {
  constructor(@Inject(SalesFileService) readonly files: SalesFileService) {}
  @Post('sales-orders/:id/price-files')
  @RequirePermission('attachment.create')
  async presign(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    if (
      typeof req.headers['if-match'] !== 'string' ||
      !/^"v[1-9]\d*"$/.test(req.headers['if-match'])
    )
      throw AppError.validation('If-Match', 'REQUIRED', 'Versi draf wajib.');
    return success(
      req,
      await this.files.presign(
        req.actor,
        key(req),
        uuid.parse(id),
        parseExpectedVersion(req),
        body,
        context(req),
      ),
    );
  }
  @Get('sales-orders/:id/price-files')
  @RequirePermission('attachment.read')
  async list(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    return success(req, await this.files.list(req.actor, uuid.parse(id), context(req)));
  }
  @Put('sales-price-files/:id/upload')
  @RequirePermission('attachment.create')
  async upload(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    const parsed = cap.omit({ approval_id: true }).parse(query);
    if (!Buffer.isBuffer(body) || req.headers['content-type'] !== 'application/octet-stream')
      throw AppError.validation('file', 'RAW_BYTES_REQUIRED', 'Unggah PNG sebagai bytes.');
    return success(
      req,
      await this.files.upload(
        req.actor,
        uuid.parse(id),
        body,
        parsed.until,
        parsed.signature,
        context(req),
      ),
    );
  }
  @Post('sales-price-files/:id/complete')
  @HttpCode(202)
  @RequirePermission('attachment.create')
  async complete(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    z.object({})
      .strict()
      .parse(body ?? {});
    return success(req, await this.files.queue(req.actor, key(req), uuid.parse(id), context(req)));
  }
  @Post('sales-price-files/:id/cancel')
  @HttpCode(202)
  @RequirePermission('attachment.create')
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    z.object({})
      .strict()
      .parse(body ?? {});
    return success(req, await this.files.cancel(req.actor, key(req), uuid.parse(id), context(req)));
  }
  @Get('sales-price-attachments/:id/download')
  @RequirePermission('attachment.read')
  async instruction(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    privateReply(reply);
    const parsed = approval.parse(query);
    return success(
      req,
      await this.files.instruction(req.actor, uuid.parse(id), context(req), parsed.approval_id),
    );
  }
  @Get('sales-price-attachments/:id/content')
  @RequirePermission('attachment.read')
  async content(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
    @Res() reply: FastifyReply,
  ) {
    privateReply(reply);
    const parsed = cap.parse(query);
    const bytes = await this.files.download(
      req.actor,
      uuid.parse(id),
      parsed.until,
      parsed.signature,
      context(req),
      parsed.approval_id,
    );
    return reply
      .header('Content-Disposition', `attachment; filename="bukti-harga-${id}.png"`)
      .type('image/png')
      .send(bytes);
  }
}
