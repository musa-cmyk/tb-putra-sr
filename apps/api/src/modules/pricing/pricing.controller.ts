import {
  Body,
  Controller,
  Get,
  Headers,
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
  AppError,
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { PRICE_ACTION, PRICE_SUBJECT } from './pricing-approval.adapter.js';
import { PricingService } from './pricing.service.js';
import { pricePage } from './pricing.schemas.js';
const uuid = z.string().uuid();
const requestSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
    expected_version: z.number().int().positive().optional(),
    supersedes_approval_request_id: uuid.nullable().optional(),
  })
  .strict();
function expected(req: AuthenticatedRequest, body: unknown) {
  const value = z
    .object({ expected_version: z.number().int().positive().optional() })
    .passthrough()
    .parse(body).expected_version;
  if (!req.headers['if-match'])
    throw AppError.validation('If-Match', 'REQUIRED', 'Current ETag is required');
  const version = parseExpectedVersion(req, value);
  if (!Number.isSafeInteger(version) || version < 1 || (value !== undefined && value !== version))
    throw AppError.validation(
      'expected_version',
      'VERSION_MISMATCH',
      'If-Match and expected_version must agree',
    );
  return version;
}
function response(req: AuthenticatedRequest, reply: FastifyReply, row: { version_no: number }) {
  reply.header('ETag', `"v${row.version_no}"`);
  return success(req, row);
}
@Controller('price-lists')
@RequireCompanyContext()
export class PricingController {
  constructor(
    readonly service: PricingService,
    readonly approvals: ApprovalRequestService,
  ) {}
  @Get() @RequirePermission('master.price_list.read') async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = pricePage.parse(query),
      result = await this.service.list(req.actor, input);
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Get(':id') @RequirePermission('master.price_list.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(req, reply, await this.service.detail(req.actor, uuid.parse(id)));
  }
  @Post() @RequirePermission('master.price_list.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(req, reply, await this.service.save(req.actor, key, body));
  }
  @Patch(':id') @RequirePermission('master.price_list.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.save(req.actor, key, body, uuid.parse(id), expected(req, body)),
    );
  }
  @Get(':id/items') @RequirePermission('master.price_list.read') async items(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    const input = pricePage.parse(query),
      result = await this.service.list(req.actor, input, uuid.parse(id));
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Post(':id/items') @RequirePermission('master.price_list.create') async createItem(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.save(req.actor, key, body, undefined, undefined, uuid.parse(id)),
    );
  }
  @Patch(':id/items/:itemId') @RequirePermission('master.price_list.update') async updateItem(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Param('itemId') item: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.save(
        req.actor,
        key,
        body,
        uuid.parse(item),
        expected(req, body),
        uuid.parse(id),
      ),
    );
  }
  @Post(':id/items/:itemId/requests') @RequirePermission('master.price_list.update') async request(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = requestSchema.parse(body),
      version = expected(req, body);
    return this.service.db.transaction().execute(async (trx) => {
      await this.service.authorize(trx, req.actor, 'master.price_list.update');
      const item = await this.service.row(trx, req.actor, uuid.parse(itemId), true),
        parent = await this.service.row(trx, req.actor, uuid.parse(id));
      if (item.price_list_id !== parent.id)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Pricing resource not found');
      if (
        parent.customer_id &&
        !(await this.service.access.hasPermission(req.actor, 'master.customer.read', trx))
      )
        throw new AppError(
          403,
          'FORBIDDEN',
          'Customer read authority is required for contract authoring',
        );
      const proposal = {
        sku_id: item.sku_id,
        unit_id: item.unit_id,
        selling_price: item.selling_price,
        minimum_price: item.minimum_price,
        supersedes_price_item_id: item.supersedes_price_item_id,
        supersedes_price_item_version_no: item.supersedes_price_item_version_no,
        effective_from: item.effective_from,
        effective_to: item.effective_to,
        price_list_id: parent.id,
        price_list_version_no: parent.version_no,
        ...(parent.customer_id
          ? {
              contract_customer_id: parent.customer_id,
              contract_reference: parent.contract_reference,
              contract_branch_id: parent.branch_id,
            }
          : {}),
        reason: input.reason,
      };
      return success(
        req,
        await this.approvals.createWithinTransaction(trx, req.actor, key, {
          subjectType: PRICE_SUBJECT,
          subjectId: item.id,
          actionCode: PRICE_ACTION,
          payloadSchemaVersion: parent.customer_id ? 2 : 1,
          expectedSubjectVersion: version,
          proposedPayload: proposal,
          supersedesApprovalRequestId: input.supersedes_approval_request_id ?? null,
        }),
      );
    });
  }
}
