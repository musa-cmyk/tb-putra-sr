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
  AppError,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { CustomerMasterService } from './customer.service.js';
import {
  customerCreate,
  customerUpdate,
  customerTypeCreate,
  customerTypeUpdate,
  customerPage,
  customerDeactivate,
} from './customer.schemas.js';
const uuid = z.string().uuid();
export function expected(req: AuthenticatedRequest, value?: number) {
  if (!req.headers['if-match'])
    throw AppError.validation('If-Match', 'REQUIRED', 'Current ETag is required');
  const version = parseExpectedVersion(req, value);
  if (!Number.isSafeInteger(version) || version < 1 || (value !== undefined && value !== version))
    throw AppError.validation(
      'expected_version',
      'CURRENT_VERSION_REQUIRED',
      'If-Match and expected version must agree',
    );
  return version;
}
export function response(
  req: AuthenticatedRequest,
  reply: FastifyReply,
  row: { version_no: number },
) {
  reply.header('ETag', `"v${row.version_no}"`);
  return success(req, row);
}
@Controller('customer-types')
@RequireCompanyContext()
export class CustomerTypeController {
  constructor(private readonly service: CustomerMasterService) {}
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.customer_type.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = customerDeactivate.parse(body);
    return response(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        'customer_type',
        key,
        uuid.parse(id),
        expected(req, input.expected_version),
        input,
      ),
    );
  }
  @Get() @RequirePermission('master.customer_type.read') async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = customerPage.parse(query),
      result = await this.service.list(req.actor, 'customer_type', input);
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Get(':id') @RequirePermission('master.customer_type.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(
      req,
      reply,
      await this.service.detail(req.actor, 'customer_type', uuid.parse(id)),
    );
  }
  @Post() @RequirePermission('master.customer_type.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.saveType(req.actor, key, customerTypeCreate.parse(body)),
    );
  }
  @Patch(':id') @RequirePermission('master.customer_type.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = customerTypeUpdate.parse(body);
    return response(
      req,
      reply,
      await this.service.saveType(
        req.actor,
        key,
        input,
        uuid.parse(id),
        expected(req, expected_version),
      ),
    );
  }
}
@Controller('customers')
@RequireCompanyContext()
export class CustomerController {
  constructor(private readonly service: CustomerMasterService) {}
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('master.customer.deactivate')
  async deactivate(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = customerDeactivate.parse(body);
    return response(
      req,
      reply,
      await this.service.deactivate(
        req.actor,
        'customer',
        key,
        uuid.parse(id),
        expected(req, input.expected_version),
        input,
      ),
    );
  }
  @Get() @RequirePermission('master.customer.read') async list(
    @Req() req: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    const input = customerPage.parse(query),
      result = await this.service.list(req.actor, 'customer', input);
    return success(req, result.items, { page_size: input.page_size, next_cursor: result.next });
  }
  @Get(':id') @RequirePermission('master.customer.read') async detail(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return response(req, reply, await this.service.detail(req.actor, 'customer', uuid.parse(id)));
  }
  @Post() @RequirePermission('master.customer.create') async create(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return response(
      req,
      reply,
      await this.service.saveCustomer(req.actor, key, customerCreate.parse(body)),
    );
  }
  @Patch(':id') @RequirePermission('master.customer.update') async update(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const { expected_version, ...input } = customerUpdate.parse(body);
    return response(
      req,
      reply,
      await this.service.saveCustomer(
        req.actor,
        key,
        input,
        uuid.parse(id),
        expected(req, expected_version),
      ),
    );
  }
}
