import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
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
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { ProductSkuService } from './product-sku.service.js';
import { ProductImageService } from './product-image.service.js';

const uuid = z.string().uuid();
const activeQuery = z.enum(['true', 'false']).transform((value) => value === 'true');
const pageFields = {
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).optional(),
  search: z.string().trim().max(200).optional(),
  active: activeQuery.optional(),
};
export const productPageSchema = z
  .object({ ...pageFields, category_id: uuid.optional(), brand_id: uuid.optional() })
  .strict();
export const skuPageSchema = z.object(pageFields).strict();
export const productCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(48),
    name: z.string().trim().min(1).max(200),
    alias: z.string().max(200).nullable().optional(),
    category_id: uuid,
    brand_id: uuid.nullable().optional(),
    description: z.string().max(10_000).nullable().optional(),
    returnable: z.boolean().optional(),
  })
  .strict();
export const productUpdateSchema = productCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
/** STOK-MIN-01: minimum stock in the base unit, up to 4 decimals; 0 = not watched. */
const minStock = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/u, 'Use digits, for example 10 or 2.5');
export const skuCreateSchema = z
  .object({
    sku: z.string().trim().min(1).max(64),
    base_unit_id: uuid,
    purchase_enabled: z.boolean().optional(),
    sales_enabled: z.boolean().optional(),
    min_stock_default: minStock.optional(),
  })
  .strict();
export const skuUpdateSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).optional(),
    base_unit_id: uuid.optional(),
    purchase_enabled: z.boolean().optional(),
    sales_enabled: z.boolean().optional(),
    min_stock_default: minStock.optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
const versionSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();

function etag(reply: FastifyReply, version: number): void {
  reply.header('ETag', `"v${version}"`);
}

@Controller('master/products')
@RequireCompanyContext()
export class ProductsController {
  constructor(
    private readonly service: ProductSkuService,
    private readonly images: ProductImageService,
  ) {}

  // IMG-01: current product photo as bytes (signature-checked type, no sniffing, no scripts).
  @Get(':id/image')
  @RequirePermission('master.product.read')
  async image(
    @Req() request: AuthenticatedRequest,
    @Res() reply: FastifyReply,
    @Param('id') id: string,
  ) {
    const image = await this.images.read(request.actor.companyId, uuid.parse(id));
    const tag = `"${image.sha256}"`;
    reply
      .header('Cache-Control', 'private, max-age=300')
      .header('ETag', tag)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', 'inline');
    if (request.headers['if-none-match'] === tag) return reply.code(304).send();
    return reply.type(image.mime).send(image.bytes);
  }

  @Put(':id/image')
  @RequirePermission('master.product.update')
  async setImage(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    if (!Buffer.isBuffer(body) || request.headers['content-type'] !== 'application/octet-stream')
      throw AppError.validation('file', 'RAW_BYTES_REQUIRED', 'Send the photo as raw bytes');
    const result = await this.images.set(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request),
      body,
    );
    reply.header('Cache-Control', 'no-store');
    etag(reply, result.version_no);
    return success(request, result);
  }

  @Delete(':id/image')
  @RequirePermission('master.product.update')
  async removeImage(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
  ) {
    const result = await this.images.remove(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request),
    );
    reply.header('Cache-Control', 'no-store');
    etag(reply, result.version_no);
    return success(request, result);
  }

  @Get()
  @RequirePermission('master.product.read')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = productPageSchema.parse(query);
    const result = await this.service.products(request.actor.companyId, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.search ? { search: input.search } : {}),
      ...(input.active === undefined ? {} : { active: input.active }),
      ...(input.category_id ? { categoryId: input.category_id } : {}),
      ...(input.brand_id ? { brandId: input.brand_id } : {}),
    });
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }

  @Post()
  @RequirePermission('master.product.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const item = await this.service.createProduct(
      request.actor,
      key,
      productCreateSchema.parse(body),
    );
    etag(reply, item.version_no);
    return success(request, item);
  }

  @Get(':id')
  @RequirePermission('master.product.read')
  async get(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    const item = await this.service.product(request.actor.companyId, uuid.parse(id));
    etag(reply, item.version_no);
    return success(request, item);
  }

  @Patch(':id')
  @RequirePermission('master.product.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = productUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const item = await this.service.updateProduct(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, version),
      changes,
    );
    etag(reply, item.version_no);
    return success(request, item);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('master.product.deactivate')
  activate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, true);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.product.deactivate')
  deactivate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, false);
  }

  @Get(':productId/skus')
  @RequirePermission('master.sku.read')
  async skus(
    @Req() request: AuthenticatedRequest,
    @Param('productId') productId: string,
    @Query() query: unknown,
  ) {
    const input = skuPageSchema.parse(query);
    const result = await this.service.skus(request.actor.companyId, uuid.parse(productId), {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.search ? { search: input.search } : {}),
      ...(input.active === undefined ? {} : { active: input.active }),
    });
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }

  @Post(':productId/skus')
  @RequirePermission('master.sku.create')
  async createSku(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('productId') productId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const item = await this.service.createSku(
      request.actor,
      key,
      uuid.parse(productId),
      skuCreateSchema.parse(body),
    );
    etag(reply, item.version_no);
    return success(request, item);
  }

  private async lifecycle(
    request: AuthenticatedRequest,
    reply: FastifyReply,
    id: string,
    key: string,
    body: unknown,
    active: boolean,
  ) {
    const input = versionSchema.parse(body);
    const item = await this.service.setProductActive(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      active,
    );
    etag(reply, item.version_no);
    return success(request, item);
  }
}

@Controller('master/skus')
@RequireCompanyContext()
export class SkusController {
  constructor(private readonly service: ProductSkuService) {}

  @Get(':id')
  @RequirePermission('master.sku.read')
  async get(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    const item = await this.service.sku(request.actor.companyId, uuid.parse(id));
    etag(reply, item.version_no);
    return success(request, item);
  }

  @Patch(':id')
  @RequirePermission('master.sku.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = skuUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const item = await this.service.updateSku(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, version),
      changes,
    );
    etag(reply, item.version_no);
    return success(request, item);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('master.sku.deactivate')
  activate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, true);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.sku.deactivate')
  deactivate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, false);
  }

  private async lifecycle(
    request: AuthenticatedRequest,
    reply: FastifyReply,
    id: string,
    key: string,
    body: unknown,
    active: boolean,
  ) {
    const input = versionSchema.parse(body);
    const item = await this.service.setSkuActive(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      active,
    );
    etag(reply, item.version_no);
    return success(request, item);
  }
}
