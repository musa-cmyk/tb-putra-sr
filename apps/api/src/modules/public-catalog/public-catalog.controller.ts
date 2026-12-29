import { Controller, Get, Inject, Param, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../../common/decorators.js';
import { success } from '../../common/contracts.js';
import { PublicCatalogService } from './public-catalog.service.js';

@Controller('public')
@Public()
export class PublicCatalogController {
  constructor(@Inject(PublicCatalogService) private readonly service: PublicCatalogService) {}
  private readOnly(reply: FastifyReply, query: unknown) {
    reply.header('Cache-Control', 'no-store');
    z.object({}).strict().parse(query);
  }
  @Get('site')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async site(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    this.readOnly(reply, query);
    return success(request, await this.service.site(request));
  }
  @Get('products')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async products(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    reply.header('Cache-Control', 'no-store');
    const result = await this.service.products(request, query);
    return success(request, result.data, {
      page_size: result.page_size,
      next_cursor: result.next_cursor,
    });
  }
  @Get('products/:slug')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async detail(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('slug') slug: string,
    @Query() query: unknown,
  ) {
    this.readOnly(reply, query);
    return success(request, await this.service.detail(request, slug));
  }
  @Get('products/:slug/image')
  @RouteConfig({ rateLimit: { max: 600, timeWindow: '1 minute' } })
  async image(
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
    @Param('slug') slug: string,
    @Query() query: unknown,
  ) {
    // IMG-01: bytes of the approved public photo; the version query is only a cache key.
    z.object({
      v: z
        .string()
        .regex(/^[0-9a-f]{1,64}$/u)
        .optional(),
    })
      .strict()
      .parse(query);
    const photo = await this.service.image(request, slug);
    const etag = `"${photo.sha256}"`;
    reply
      .header('Content-Type', photo.mime)
      .header('Cache-Control', 'public, max-age=300')
      .header('ETag', etag)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', 'inline');
    if (request.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.status(200).send(photo.bytes);
  }
  @Get('brands')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async brands(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    this.readOnly(reply, query);
    return success(request, await this.service.brands(request));
  }
  @Get('categories')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async categories(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    this.readOnly(reply, query);
    return success(request, await this.service.categories(request));
  }
  @Get('branches')
  @RouteConfig({ rateLimit: { max: 300, timeWindow: '1 minute' } })
  async branches(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Query() query: unknown,
  ) {
    this.readOnly(reply, query);
    return success(request, await this.service.branches(request));
  }
}
