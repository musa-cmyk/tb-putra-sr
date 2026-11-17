import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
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
import { StockAdjustmentService } from './stock-adjustment.service.js';

const uuid = z.string().uuid();
const quantity = z
  .string()
  .trim()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u);
const line = z
  .object({
    sku_id: uuid,
    stock_location_id: uuid,
    sku_unit_id: uuid,
    quantity_delta: quantity,
    reason_code_id: uuid.nullable().optional(),
    note: z.string().max(2000).nullable().optional(),
  })
  .strict();
const createSchema = z
  .object({
    warehouse_id: uuid,
    adjustment_type: z.string().trim().min(1).max(16),
    reason_code_id: uuid,
    notes: z.string().max(4000).nullable().optional(),
    lines: z.array(line).min(1).max(200),
  })
  .strict();
const updateSchema = z
  .object({
    reason_code_id: uuid.optional(),
    notes: z.string().max(4000).nullable().optional(),
    lines: z.array(line).min(1).max(200).optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();
const commandSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();
const postSchema = commandSchema.extend({
  posting_at: z.string().datetime({ offset: true }).optional(),
});
const listSchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).optional(),
    status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'POSTED', 'CANCELLED']).optional(),
    warehouse_id: uuid.optional(),
  })
  .strict();

@Controller('stock-adjustments')
@RequireCompanyContext({ allowBranchScope: true })
export class StockAdjustmentController {
  constructor(private readonly service: StockAdjustmentService) {}

  @Get()
  @RequirePermission('inventory.adjustment.read')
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

  @Get(':adjustmentId')
  @RequirePermission('inventory.adjustment.read')
  async detail(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('adjustmentId') adjustmentId: string,
  ) {
    const result = await this.service.detail(request.actor, uuid.parse(adjustmentId));
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post()
  @RequirePermission('inventory.adjustment.create')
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

  @Patch(':adjustmentId')
  @RequirePermission('inventory.adjustment.create')
  async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('adjustmentId') adjustmentId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = updateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const result = await this.service.update(
      request.actor,
      key,
      uuid.parse(adjustmentId),
      parseExpectedVersion(request, version),
      changes,
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':adjustmentId/submit')
  @HttpCode(200)
  @RequirePermission('inventory.adjustment.create')
  async submit(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('adjustmentId') adjustmentId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = commandSchema.parse(body);
    const result = await this.service.submitForApproval(
      request.actor,
      key,
      uuid.parse(adjustmentId),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':adjustmentId/post')
  @HttpCode(200)
  @RequirePermission('inventory.adjustment.post')
  async post(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('adjustmentId') adjustmentId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = postSchema.parse(body);
    const result = await this.service.post(
      request.actor,
      key,
      uuid.parse(adjustmentId),
      parseExpectedVersion(request, input.expected_version),
      input.posting_at,
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }

  @Post(':adjustmentId/cancel')
  @HttpCode(200)
  @RequirePermission('inventory.adjustment.create')
  async cancel(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('adjustmentId') adjustmentId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = commandSchema.parse(body);
    const result = await this.service.cancel(
      request.actor,
      key,
      uuid.parse(adjustmentId),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${result.version_no}"`);
    return success(request, result);
  }
}
