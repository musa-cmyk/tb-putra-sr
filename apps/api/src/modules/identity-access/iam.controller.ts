import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { AuthService } from '../authentication/auth.service.js';
import { IamAdministrationService } from './iam-administration.service.js';

const uuid = z.string().uuid();
const roleAssignmentSchema = z
  .object({
    role_id: uuid,
    effective_from: z.iso.datetime({ offset: true }),
    effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => !value.effective_to || new Date(value.effective_to) > new Date(value.effective_from),
    {
      path: ['effective_to'],
      message: 'must be after effective_from',
    },
  );
const scopeSchema = z
  .object({
    scope_type: z.enum(['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER']),
    scope_id: uuid,
    effect: z.enum(['ALLOW', 'DENY']),
  })
  .strict();
const permissionSchema = z
  .object({ permission_id: uuid, effect: z.enum(['ALLOW', 'DENY']) })
  .strict();
const replacePermissionsSchema = z
  .object({
    permissions: z.array(permissionSchema).max(500),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();
const revokeSessionsSchema = z
  .object({
    session_id: uuid.optional(),
    expected_version: z.number().int().positive().optional(),
    reason: z.string().trim().min(3).max(160),
  })
  .strict()
  .refine((value) => !value.session_id || value.expected_version !== undefined, {
    path: ['expected_version'],
    message: 'is required when session_id is supplied',
  });

@Controller()
@RequireCompanyContext()
export class IamController {
  constructor(
    private readonly iam: IamAdministrationService,
    private readonly auth: AuthService,
  ) {}

  @Get('permissions')
  @RequirePermission('admin.permission.read')
  async permissions(@Req() request: AuthenticatedRequest) {
    return success(request, await this.iam.permissions());
  }

  @Get('users/:userId/roles')
  @RequirePermission('admin.user_role.read')
  async roles(@Req() request: AuthenticatedRequest, @Param('userId') userId: string) {
    return success(request, await this.iam.userRoles(request.actor.companyId, uuid.parse(userId)));
  }

  @Post('users/:userId/roles')
  @HttpCode(200)
  @RequirePermission('admin.user_role.assign')
  async assignRole(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.iam.assignRole(
        request.actor,
        uuid.parse(userId),
        key,
        roleAssignmentSchema.parse(body),
      ),
    );
  }

  @Delete('users/:userId/roles/:roleId')
  @HttpCode(200)
  @RequirePermission('admin.user_role.revoke')
  async revokeRole(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('roleId') roleId: string,
    @Headers('idempotency-key') key: string,
  ) {
    return success(
      request,
      await this.iam.revokeRole(request.actor, uuid.parse(userId), uuid.parse(roleId), key),
    );
  }

  @Get('users/:userId/scopes')
  @RequirePermission('admin.user_scope.read')
  async scopes(@Req() request: AuthenticatedRequest, @Param('userId') userId: string) {
    return success(request, await this.iam.userScopes(request.actor.companyId, uuid.parse(userId)));
  }

  @Post('users/:userId/scopes')
  @HttpCode(200)
  @RequirePermission('admin.user_scope.assign')
  async assignScope(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    return success(
      request,
      await this.iam.assignScope(request.actor, uuid.parse(userId), key, scopeSchema.parse(body)),
    );
  }

  @Delete('users/:userId/scopes/:scopeKey')
  @HttpCode(200)
  @RequirePermission('admin.user_scope.revoke')
  async revokeScope(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Param('scopeKey') scopeKey: string,
    @Headers('idempotency-key') key: string,
  ) {
    return success(
      request,
      await this.iam.revokeScope(request.actor, uuid.parse(userId), scopeKey, key),
    );
  }

  @Put('roles/:roleId/permissions')
  @HttpCode(200)
  @RequirePermission('admin.role_permission.manage')
  async replacePermissions(
    @Req() request: AuthenticatedRequest,
    @Param('roleId') roleId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = replacePermissionsSchema.parse(body);
    return success(
      request,
      await this.iam.replaceRolePermissions(
        request.actor,
        uuid.parse(roleId),
        key,
        parseExpectedVersion(request, input.expected_version),
        input.permissions,
      ),
    );
  }

  @Post('users/:userId/sessions/revoke')
  @HttpCode(200)
  @RequirePermission('admin.user_session.revoke')
  async revokeSessions(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = revokeSessionsSchema.parse(body);
    return success(
      request,
      await this.auth.revokeUserSessions(
        request.actor,
        uuid.parse(userId),
        input.session_id,
        input.expected_version,
        key,
        input.reason,
      ),
    );
  }
}
