import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { BranchPublicationService } from './branch-publication.service.js';
import { branchPublication, publicationVersion } from './publication.schemas.js';
import { publicationExpected } from './product-publication.controller.js';
const uuid = z.string().uuid(),
  command = branchPublication.extend({ expected_version: z.number().int().positive().optional() });
const response = (req: AuthenticatedRequest, reply: FastifyReply, row: { version_no: number }) => {
  reply.header('Cache-Control', 'no-store');
  reply.header('ETag', `"v${row.version_no}"`);
  return success(req, row);
};
@Controller('branches')
@RequireCompanyContext()
export class BranchPublicationController {
  constructor(@Inject(BranchPublicationService) readonly service: BranchPublicationService) {}
  @Get(':id/publication')
  @RequirePermission('public.branch.read')
  async read(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(req, reply, await this.service.read(req.actor, uuid.parse(id)));
  }
  @Post(':id/publication/preview')
  @HttpCode(200)
  @RequirePermission('public.branch.preview')
  async preview(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.preview(req.actor, uuid.parse(id), body));
  }
  @Post(':id/publication/publish')
  @HttpCode(200)
  @RequirePermission('public.branch.publish')
  async publish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...candidate } = command.parse(body);
    return response(
      req,
      reply,
      await this.service.command(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, expected_version),
        true,
        candidate,
      ),
    );
  }
  @Post(':id/publication/unpublish')
  @HttpCode(200)
  @RequirePermission('public.branch.publish')
  async unpublish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version } = publicationVersion.parse(body);
    return response(
      req,
      reply,
      await this.service.command(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, expected_version),
        false,
      ),
    );
  }
}
