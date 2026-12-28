import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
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
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { ProductPublicationService } from './product-publication.service.js';
import {
  productPublication,
  publicationBulk,
  publicationList,
  publicationVersion,
} from './publication.schemas.js';

const uuid = z.string().uuid();
const candidate = productPublication.extend({
  expected_version: z.number().int().positive().optional(),
});
const skuCandidate = publicationVersion.extend({ parent_candidate: productPublication.optional() });
export function publicationExpected(request: AuthenticatedRequest, value?: number) {
  const header = request.headers['if-match'];
  if (header === undefined && value === undefined)
    throw AppError.validation('expected_version', 'REQUIRED', 'Current version is required');
  if (
    header !== undefined &&
    (typeof header !== 'string' || !/^(?:(?:W\/)?"v?[1-9]\d*"|v?[1-9]\d*)$/.test(header))
  )
    throw AppError.validation('If-Match', 'INVALID_VERSION', 'Current ETag is invalid');
  const version = parseExpectedVersion(request, value);
  if (!Number.isSafeInteger(version) || version < 1 || (value !== undefined && version !== value))
    throw AppError.validation(
      'expected_version',
      'VERSION_MISMATCH',
      'If-Match and expected_version must agree',
    );
  return version;
}
function response(request: AuthenticatedRequest, reply: FastifyReply, row: { version_no: number }) {
  reply.header('ETag', `"v${row.version_no}"`);
  reply.header('Cache-Control', 'no-store');
  return success(request, row);
}
@Controller('products')
@RequireCompanyContext()
export class ProductPublicationController {
  constructor(@Inject(ProductPublicationService) readonly service: ProductPublicationService) {}
  @Get(':id/publication')
  @RequirePermission('public.product.read')
  async read(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(req, reply, await this.service.read(req.actor, uuid.parse(id)));
  }
  @Post(':id/publication/preview')
  @HttpCode(200)
  @RequirePermission('public.product.preview')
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
  @RequirePermission('public.product.publish')
  async publish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = candidate.parse(body);
    return response(
      req,
      reply,
      await this.service.command(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, expected_version),
        true,
        input,
      ),
    );
  }
  @Post(':id/publication/unpublish')
  @HttpCode(200)
  @RequirePermission('public.product.publish')
  async unpublish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = publicationVersion.parse(body);
    return response(
      req,
      reply,
      await this.service.command(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, input.expected_version),
        false,
      ),
    );
  }
}
/** PUB-EASY-01 (Owner 2026-12-29): fill or empty the public catalog in one press. */
@Controller('publication/products')
@RequireCompanyContext()
export class CatalogPublicationController {
  constructor(@Inject(ProductPublicationService) readonly service: ProductPublicationService) {}
  @Get()
  @RequirePermission('public.product.read')
  async list(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.list(req.actor, publicationList.parse(query)));
  }
  @Post('bulk')
  @HttpCode(200)
  @RequirePermission('public.product.publish')
  async bulk(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    return success(req, await this.service.bulk(req.actor, key, publicationBulk.parse(body)));
  }
}
@Controller('skus')
@RequireCompanyContext()
export class SkuPublicationController {
  constructor(@Inject(ProductPublicationService) readonly service: ProductPublicationService) {}
  @Post(':id/publication/publish')
  @HttpCode(200)
  @RequirePermission('public.sku.publish')
  async publish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = skuCandidate.parse(body);
    return response(
      req,
      reply,
      await this.service.skuCommand(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, input.expected_version),
        true,
        input.parent_candidate,
      ),
    );
  }
  @Post(':id/publication/unpublish')
  @HttpCode(200)
  @RequirePermission('public.sku.publish')
  async unpublish(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = publicationVersion.parse(body);
    return response(
      req,
      reply,
      await this.service.skuCommand(
        req.actor,
        key,
        uuid.parse(id),
        publicationExpected(req, input.expected_version),
        false,
      ),
    );
  }
}
