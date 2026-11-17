import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { StockOpnameService } from './stock-opname.service.js';

const uuid = z.string().uuid();
const quantity = z
  .string()
  .trim()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u);
const createSchema = z
  .object({
    warehouse_id: uuid,
    reason_code_id: uuid,
    notes: z.string().max(4000).nullable().optional(),
    freeze_movement: z.boolean().optional(),
    lines: z
      .array(z.object({ sku_id: uuid, stock_location_id: uuid }).strict())
      .min(1)
      .max(500),
  })
  .strict();
const countSchema = z
  .object({
    expected_version: z.number().int().positive().optional(),
    lines: z
      .array(
        z
          .object({
            line_id: uuid,
            counted_qty_base: quantity,
            reason_code_id: uuid.nullable().optional(),
            note: z.string().max(2000).nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();
const commandSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();
const listSchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).optional(),
    status: z
      .enum(['DRAFT', 'COUNTING', 'REVIEW', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'CANCELLED'])
      .optional(),
    warehouse_id: uuid.optional(),
  })
  .strict();

@Controller('stock-opnames')
@RequireCompanyContext({ allowBranchScope: true })
export class StockOpnameController {
  constructor(private readonly service: StockOpnameService) {}

  @Get()
  @RequirePermission('inventory.opname.read')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = listSchema.parse(query);
    const result = await this.service.list(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.warehouse_id ? { warehouseId: input.warehouse_id } : {}),
    });
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }

  @Get(':opnameId')
  @RequirePermission('inventory.opname.read')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('opnameId') opnameId: string,
  ) {
    const result = await this.service.detail(request.actor, uuid.parse(opnameId));
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post()
  @RequirePermission('inventory.opname.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const result = await this.service.create(request.actor, key, createSchema.parse(body));
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Put(':opnameId/counts')
  @RequirePermission('inventory.opname.count')
  async counts(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('opnameId') opnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = countSchema.parse(body);
    const result = await this.service.updateCounts(
      request.actor,
      key,
      uuid.parse(opnameId),
      parseExpectedVersion(request, input.expected_version),
      { lines: input.lines },
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':opnameId/review')
  @HttpCode(200)
  @RequirePermission('inventory.opname.review')
  async review(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('opnameId') opnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = commandSchema.parse(body);
    const result = await this.service.review(
      request.actor,
      key,
      uuid.parse(opnameId),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':opnameId/post')
  @HttpCode(200)
  @RequirePermission('inventory.opname.post')
  async post(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('opnameId') opnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = commandSchema.parse(body);
    const result = await this.service.post(
      request.actor,
      key,
      uuid.parse(opnameId),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':opnameId/cancel')
  @HttpCode(200)
  @RequirePermission('inventory.opname.create')
  async cancel(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('opnameId') opnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = commandSchema.parse(body);
    const result = await this.service.cancel(
      request.actor,
      key,
      uuid.parse(opnameId),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }
}
