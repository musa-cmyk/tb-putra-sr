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
import { isPositiveTransferQuantity } from './stock-transfer-quantity.js';
import { StockTransferService } from './stock-transfer.service.js';

const uuid = z.string().uuid();
const qty = z
  .string()
  .trim()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/u);
const positive = qty.refine(isPositiveTransferQuantity);
const line = z
  .object({
    sku_id: uuid,
    sku_unit_id: uuid,
    source_stock_location_id: uuid,
    destination_stock_location_id: uuid,
    quantity: positive,
  })
  .strict();
const create = z
  .object({
    source_warehouse_id: uuid,
    destination_warehouse_id: uuid,
    reason_code_id: uuid,
    notes: z.string().max(4000).nullable().optional(),
    lines: z.array(line).min(1).max(500),
  })
  .strict();
const update = z
  .object({
    expected_version: z.number().int().positive().optional(),
    reason_code_id: uuid,
    notes: z.string().max(4000).nullable().optional(),
    lines: z.array(line).min(1).max(500),
  })
  .strict();
const command = z.object({ expected_version: z.number().int().positive().optional() }).strict();
const dispatch = z
  .object({
    expected_version: z.number().int().positive().optional(),
    dispatch_id: uuid,
    lines: z
      .array(z.object({ line_id: uuid, quantity_base: positive }).strict())
      .min(1)
      .max(500),
  })
  .strict();
const receipt = z
  .object({
    expected_version: z.number().int().positive().optional(),
    receipt_id: uuid,
    lines: z
      .array(
        z
          .object({
            line_id: uuid,
            accepted_qty_base: qty,
            damaged_qty_base: qty.optional(),
            rejected_qty_base: qty.optional(),
            shortage_qty_base: qty.optional(),
            overage_qty_base: qty.optional(),
            reason_code_id: uuid.optional(),
            notes: z.string().max(2000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict();
const statuses = [
  'DRAFT',
  'REQUESTED',
  'APPROVED',
  'PICKING',
  'SHIPPED',
  'IN_TRANSIT',
  'PARTIAL_RECEIVED',
  'RECEIVED',
  'COMPLETED',
  'CANCELLED',
] as const;
const list = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).optional(),
    status: z.enum(statuses).optional(),
  })
  .strict();
const discrepancy = z
  .object({
    expected_version: z.number().int().positive().optional(),
    line_id: uuid,
    category: z.enum([
      'SHORT_RECEIPT',
      'OVER_RECEIPT',
      'DAMAGED',
      'REJECTED',
      'WRONG_ITEM',
      'OTHER',
    ]),
    quantity_base: positive,
    reason_code_id: uuid,
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const resolution = z
  .object({
    expected_version: z.number().int().positive().optional(),
    resolution_code: z.enum(['CONFIRM_SHORTAGE', 'ACCEPT_TO_QUARANTINE', 'RECORD_DISPOSITION']),
  })
  .strict();

@Controller('stock-transfers')
@RequireCompanyContext({ allowBranchScope: true })
export class StockTransferController {
  constructor(private readonly service: StockTransferService) {}
  @Get() @RequirePermission('transfer.read') async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = list.parse(query);
    const result = await this.service.list(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.status ? { status: input.status } : {}),
    });
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }
  @Get(':transferId') @RequirePermission('transfer.read') async detail(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
  ) {
    const result = await this.service.detail(request.actor, uuid.parse(id));
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post() @RequirePermission('transfer.create') async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const result = await this.service.create(request.actor, key, create.parse(body));
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Patch(':transferId') @RequirePermission('transfer.update') async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = update.parse(body);
    const result = await this.service.update(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      input,
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post(':transferId/request') @HttpCode(200) @RequirePermission('transfer.request') async request(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = command.parse(body);
    const result = await this.service.request(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post(':transferId/dispatch')
  @HttpCode(200)
  @RequirePermission('transfer.dispatch')
  async dispatch(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = dispatch.parse(body);
    const result = await this.service.dispatch(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      input,
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post(':transferId/receipts') @HttpCode(200) @RequirePermission('transfer.receive') async receive(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = receipt.parse(body);
    const result = await this.service.receive(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      input,
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post(':transferId/cancel') @HttpCode(200) @RequirePermission('transfer.cancel') async cancel(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = command.parse(body);
    const result = await this.service.cancel(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Post(':transferId/complete')
  @HttpCode(200)
  @RequirePermission('transfer.complete')
  async complete(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = command.parse(body);
    const result = await this.service.complete(
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
    );
    reply.header('ETag', `"v${String(result.version_no)}"`);
    return success(request, result);
  }
  @Get(':transferId/discrepancies') @RequirePermission('transfer.read') async discrepancies(
    @Req() request: AuthenticatedRequest,
    @Param('transferId') id: string,
  ) {
    return success(request, await this.service.discrepancies(request.actor, uuid.parse(id)));
  }
  @Get(':transferId/discrepancies/:discrepancyId')
  @RequirePermission('transfer.read')
  async discrepancy(
    @Req() request: AuthenticatedRequest,
    @Param('transferId') id: string,
    @Param('discrepancyId') discrepancyId: string,
  ) {
    return success(
      request,
      await this.service.discrepancy(request.actor, uuid.parse(id), uuid.parse(discrepancyId)),
    );
  }
  @Post(':transferId/discrepancies')
  @RequirePermission('transfer.discrepancy.resolve')
  async raiseDiscrepancy(
    @Req() request: AuthenticatedRequest,
    @Param('transferId') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = discrepancy.parse(body);
    return success(
      request,
      await this.service.raiseDiscrepancy(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, input.expected_version),
        input,
      ),
    );
  }
  @Post(':transferId/discrepancies/:discrepancyId/resolution-requests')
  @HttpCode(200)
  @RequirePermission('transfer.discrepancy.resolve')
  async requestResolution(
    @Req() request: AuthenticatedRequest,
    @Param('transferId') id: string,
    @Param('discrepancyId') discrepancyId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = resolution.parse(body);
    return success(
      request,
      await this.service.requestDiscrepancyResolution(
        request.actor,
        key,
        uuid.parse(id),
        uuid.parse(discrepancyId),
        parseExpectedVersion(request, input.expected_version),
        input,
      ),
    );
  }
}
