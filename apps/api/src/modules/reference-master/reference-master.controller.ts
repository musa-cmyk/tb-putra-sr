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
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import {
  ReferenceMasterService,
  type ReferenceKind,
  type ReferencePageInput,
} from './reference-master.service.js';

const uuid = z.string().uuid();
const activeQuery = z.enum(['true', 'false']).transform((value) => value === 'true');
export const referencePageSchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).optional(),
    search: z.string().trim().max(200).optional(),
    active: activeQuery.optional(),
  })
  .strict();
const commonCreate = {
  code: z.string().trim().min(1).max(48),
  name: z.string().trim().min(1).max(160),
};
export const categoryCreateSchema = z
  .object({ ...commonCreate, parent_id: uuid.nullable().optional() })
  .strict();
export const categoryUpdateSchema = categoryCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
export const brandCreateSchema = z
  .object({ ...commonCreate, description: z.string().max(4000).nullable().optional() })
  .strict();
export const brandUpdateSchema = brandCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
export const unitCreateSchema = z
  .object({
    code: z.string().trim().min(1).max(24),
    name: z.string().trim().min(1).max(80),
    dimension: z.string().trim().min(1).max(32),
    decimal_scale: z.number().int().min(0).max(4),
  })
  .strict();
export const unitUpdateSchema = unitCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
const versionSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();

function parsePage(query: unknown): ReferencePageInput {
  const parsed = referencePageSchema.parse(query);
  return {
    pageSize: parsed.page_size,
    ...(parsed.cursor ? { cursor: parsed.cursor } : {}),
    ...(parsed.search ? { search: parsed.search } : {}),
    ...(parsed.active === undefined ? {} : { active: parsed.active }),
  };
}

abstract class ReferenceControllerBase {
  protected abstract readonly kind: ReferenceKind;
  constructor(protected readonly service: ReferenceMasterService) {}

  protected async listItems(request: AuthenticatedRequest, query: unknown) {
    const result = await this.service.list(this.kind, request.actor.companyId, parsePage(query));
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }

  protected async getItem(request: AuthenticatedRequest, reply: FastifyReply, id: string) {
    const item = await this.service.detail(this.kind, request.actor.companyId, uuid.parse(id));
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }

  protected async lifecycle(
    request: AuthenticatedRequest,
    reply: FastifyReply,
    id: string,
    key: string,
    body: unknown,
    active: boolean,
  ) {
    const input = versionSchema.parse(body);
    const item = await this.service.setActive(
      this.kind,
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, input.expected_version),
      active,
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }
}

@Controller('master/categories')
@RequireCompanyContext()
export class CategoriesController extends ReferenceControllerBase {
  protected readonly kind = 'category' as const;

  constructor(service: ReferenceMasterService) {
    super(service);
  }

  @Get()
  @RequirePermission('master.category.read')
  list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    return this.listItems(request, query);
  }

  @Post()
  @RequirePermission('master.category.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const item = await this.service.create(
      this.kind,
      request.actor,
      key,
      categoryCreateSchema.parse(body),
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }

  @Get(':id')
  @RequirePermission('master.category.read')
  get(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return this.getItem(request, reply, id);
  }

  @Patch(':id')
  @RequirePermission('master.category.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = categoryUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const item = await this.service.update(
      this.kind,
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, version),
      changes,
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('master.category.deactivate')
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
  @RequirePermission('master.category.deactivate')
  deactivate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, false);
  }
}

@Controller('master/brands')
@RequireCompanyContext()
export class BrandsController extends ReferenceControllerBase {
  protected readonly kind = 'brand' as const;

  constructor(service: ReferenceMasterService) {
    super(service);
  }
  @Get() @RequirePermission('master.brand.read') list(
    @Req() request: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    return this.listItems(request, query);
  }
  @Post() @RequirePermission('master.brand.create') async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const item = await this.service.create(
      this.kind,
      request.actor,
      key,
      brandCreateSchema.parse(body),
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }
  @Get(':id') @RequirePermission('master.brand.read') get(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return this.getItem(request, reply, id);
  }
  @Patch(':id') @RequirePermission('master.brand.update') async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = brandUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const item = await this.service.update(
      this.kind,
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, version),
      changes,
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }
  @Post(':id/activate') @HttpCode(200) @RequirePermission('master.brand.deactivate') activate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, true);
  }
  @Post(':id/deactivate') @HttpCode(200) @RequirePermission('master.brand.deactivate') deactivate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, false);
  }
}

@Controller('master/units')
@RequireCompanyContext()
export class UnitsController extends ReferenceControllerBase {
  protected readonly kind = 'unit' as const;

  constructor(service: ReferenceMasterService) {
    super(service);
  }
  @Get() @RequirePermission('master.unit.read') list(
    @Req() request: AuthenticatedRequest,
    @Query() query: unknown,
  ) {
    return this.listItems(request, query);
  }
  @Post() @RequirePermission('master.unit.create') async create(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const item = await this.service.create(
      this.kind,
      request.actor,
      key,
      unitCreateSchema.parse(body),
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }
  @Get(':id') @RequirePermission('master.unit.read') get(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
  ) {
    return this.getItem(request, reply, id);
  }
  @Patch(':id') @RequirePermission('master.unit.update') async update(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = unitUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    const item = await this.service.update(
      this.kind,
      request.actor,
      key,
      uuid.parse(id),
      parseExpectedVersion(request, version),
      changes,
    );
    reply.header('ETag', `"v${item.version_no}"`);
    return success(request, item);
  }
  @Post(':id/activate') @HttpCode(200) @RequirePermission('master.unit.deactivate') activate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, true);
  }
  @Post(':id/deactivate') @HttpCode(200) @RequirePermission('master.unit.deactivate') deactivate(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return this.lifecycle(request, reply, id, key, body, false);
  }
}
