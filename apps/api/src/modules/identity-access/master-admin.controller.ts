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
} from '@nestjs/common';
import type { JsonValue } from '@tbpsr/database';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { MasterAdminService } from './master-admin.service.js';
import { UserPasswordService } from './user-password.service.js';

const uuid = z.string().uuid();
const pageSchema = z
  .object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: uuid.optional() })
  .strict();
const userCreateSchema = z
  .object({
    employee_id: uuid.nullable().optional(),
    username: z.string().trim().min(1).max(96),
    email: z.email().max(160).nullable().optional(),
  })
  .strict();
const userUpdateSchema = userCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
const roleCreateSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1)
      .max(48)
      .regex(/^[A-Z0-9_.-]+$/),
    name: z.string().trim().min(1).max(96),
  })
  .strict();
const roleUpdateSchema = roleCreateSchema
  .partial()
  .extend({ expected_version: z.number().int().positive().optional() })
  .strict()
  .refine((value) => value.code !== undefined || value.name !== undefined, {
    message: 'At least one mutable field is required',
  });
const versionSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();
const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ]),
);
const approvalSchema = z
  .object({
    module: z.string().trim().min(1).max(48),
    action_code: z.string().trim().min(1).max(64),
    scope_type: z.enum(['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER']),
    scope_id: uuid.nullable().optional(),
    condition_json: z.record(z.string(), jsonValue),
    effective_from: z.iso.datetime({ offset: true }),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => !value.effective_to || new Date(value.effective_to) > new Date(value.effective_from),
    { path: ['effective_to'], message: 'must be after effective_from' },
  );
const approvalUpdateSchema = z
  .object({
    module: z.string().trim().min(1).max(48).optional(),
    action_code: z.string().trim().min(1).max(64).optional(),
    scope_type: z.enum(['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER']).optional(),
    scope_id: uuid.nullable().optional(),
    condition_json: z.record(z.string(), jsonValue).optional(),
    effective_from: z.iso.datetime({ offset: true }).optional(),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });
const temporaryPasswordSchema = z
  .object({
    temporary_password: z.string().min(1).max(1024),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();
const stepSchema = z
  .object({
    step_no: z.number().int().positive(),
    approver_role_id: uuid.nullable().optional(),
    min_approvals: z.number().int().positive().default(1),
    allow_self_approval: z.boolean().default(false),
    sla_minutes: z.number().int().positive().nullable().optional(),
  })
  .strict();
const stepUpdateSchema = z
  .object({
    step_no: z.number().int().positive().optional(),
    approver_role_id: uuid.nullable().optional(),
    min_approvals: z.number().int().positive().optional(),
    allow_self_approval: z.boolean().optional(),
    sla_minutes: z.number().int().positive().nullable().optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== 'expected_version'), {
    message: 'At least one mutable field is required',
  });

@Controller('users')
@RequireCompanyContext()
export class UsersController {
  constructor(
    private readonly service: MasterAdminService,
    private readonly passwords: UserPasswordService,
  ) {}

  // DEMO-B1: temporary password; the employee must replace it at their next sign-in.
  @Post(':id/temporary-password')
  @HttpCode(200)
  @RequirePermission('admin.user.update')
  async temporaryPassword(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = temporaryPasswordSchema.parse(body);
    return success(
      request,
      await this.passwords.setTemporaryPassword(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, input.expected_version),
        input.temporary_password,
      ),
    );
  }

  @Get()
  @RequirePermission('admin.user.read')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const page = pageSchema.parse(query);
    const result = await this.service.users(request.actor.companyId, page);
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }

  @Post()
  @RequirePermission('admin.user.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.createUser(request.actor, key, userCreateSchema.parse(body)),
    );
  }

  @Get(':id')
  @RequirePermission('admin.user.read')
  async get(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return success(request, await this.service.user(request.actor.companyId, uuid.parse(id)));
  }

  @Patch(':id')
  @RequirePermission('admin.user.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = userUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    return success(
      request,
      await this.service.updateUser(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, version),
        changes,
      ),
    );
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('admin.user.deactivate')
  async deactivate(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.service.deactivateUser(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }
}

@Controller('roles')
@RequireCompanyContext()
export class RolesController {
  constructor(private readonly service: MasterAdminService) {}

  @Get()
  @RequirePermission('admin.role.read')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const page = pageSchema.parse(query);
    const result = await this.service.roles(request.actor.companyId, page);
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }
  @Post()
  @RequirePermission('admin.role.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.createRole(request.actor, key, roleCreateSchema.parse(body)),
    );
  }
  @Get(':id')
  @RequirePermission('admin.role.read')
  async get(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return success(request, await this.service.role(request.actor.companyId, uuid.parse(id)));
  }
  @Patch(':id')
  @RequirePermission('admin.role.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = roleUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    return success(
      request,
      await this.service.updateRole(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, version),
        changes,
      ),
    );
  }
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('admin.role.deactivate')
  async deactivate(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.service.deactivateRole(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }
}

@Controller('approval-policies')
@RequireCompanyContext()
export class ApprovalPoliciesController {
  constructor(private readonly service: MasterAdminService) {}
  @Get()
  @RequirePermission('admin.approval_policy.read')
  async list(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const page = pageSchema.parse(query);
    const result = await this.service.approvalPolicies(request.actor.companyId, page);
    return success(request, result.items, {
      page_size: result.items.length,
      next_cursor: result.next,
    });
  }
  @Post()
  @RequirePermission('admin.approval_policy.create')
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.createApprovalPolicy(request.actor, key, approvalSchema.parse(body)),
    );
  }
  @Get(':id')
  @RequirePermission('admin.approval_policy.read')
  async get(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    return success(
      request,
      await this.service.approvalPolicy(request.actor.companyId, uuid.parse(id)),
    );
  }
  @Patch(':id')
  @RequirePermission('admin.approval_policy.update')
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = approvalUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    return success(
      request,
      await this.service.updateApprovalPolicy(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, version),
        changes,
      ),
    );
  }
  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermission('admin.approval_policy.deactivate')
  async deactivate(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.service.deactivateApprovalPolicy(
        request.actor,
        key,
        uuid.parse(id),
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }
  @Get(':policyId/steps')
  @RequirePermission('admin.approval_policy.read')
  async steps(@Req() request: AuthenticatedRequest, @Param('policyId') policyId: string) {
    return success(
      request,
      await this.service.approvalSteps(request.actor.companyId, uuid.parse(policyId)),
    );
  }
  @Post(':policyId/steps')
  @RequirePermission('admin.approval_policy.create')
  async createStep(
    @Req() request: AuthenticatedRequest,
    @Param('policyId') policyId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.service.createApprovalStep(
        request.actor,
        key,
        uuid.parse(policyId),
        stepSchema.parse(body),
      ),
    );
  }
  @Patch(':policyId/steps/:stepId')
  @RequirePermission('admin.approval_policy.update')
  async updateStep(
    @Req() request: AuthenticatedRequest,
    @Param('policyId') policyId: string,
    @Param('stepId') stepId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = stepUpdateSchema.parse(body);
    const { expected_version: version, ...changes } = input;
    return success(
      request,
      await this.service.updateApprovalStep(
        request.actor,
        key,
        uuid.parse(policyId),
        uuid.parse(stepId),
        parseExpectedVersion(request, version),
        changes,
      ),
    );
  }
  @Post(':policyId/steps/:stepId/deactivate')
  @HttpCode(200)
  @RequirePermission('admin.approval_policy.deactivate')
  async deactivateStep(
    @Req() request: AuthenticatedRequest,
    @Param('policyId') policyId: string,
    @Param('stepId') stepId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.service.deactivateApprovalStep(
        request.actor,
        key,
        uuid.parse(policyId),
        uuid.parse(stepId),
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }
}
