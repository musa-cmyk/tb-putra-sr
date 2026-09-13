import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { AuthService } from '../authentication/auth.service.js';
import { MfaService } from '../authentication/mfa.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { ContextService } from './context.service.js';

const contextSchema = z
  .object({
    company_id: z.string().uuid(),
    branch_id: z.string().uuid().nullable().optional(),
    warehouse_id: z.string().uuid().nullable().optional(),
    counter_id: z.string().uuid().nullable().optional(),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();

const enrollSchema = z.object({ label: z.string().trim().min(1).max(96).optional() }).strict();
const confirmSchema = z
  .object({
    factor_id: z.string().uuid(),
    challenge_id: z.string().uuid(),
    challenge_token: z.string().min(32).max(1024),
    code: z.string().min(6).max(64),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();
const versionSchema = z
  .object({ expected_version: z.number().int().positive().optional() })
  .strict();

@Controller('me')
export class MeController {
  constructor(
    private readonly access: AccessPolicyService,
    private readonly contexts: ContextService,
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
  ) {}

  @Get()
  async me(@Req() request: AuthenticatedRequest) {
    return success(request, await this.access.profile(request.actor));
  }

  @Get('contexts')
  async allowedContexts(@Req() request: AuthenticatedRequest) {
    return success(request, await this.contexts.allowed(request.actor));
  }

  @Post('context')
  @HttpCode(200)
  async selectContext(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = contextSchema.parse(body);
    return success(
      request,
      await this.contexts.select(
        request.actor,
        key,
        parseExpectedVersion(request, input.expected_version),
        {
          company_id: input.company_id,
          ...(input.branch_id === undefined ? {} : { branch_id: input.branch_id }),
          ...(input.warehouse_id === undefined ? {} : { warehouse_id: input.warehouse_id }),
          ...(input.counter_id === undefined ? {} : { counter_id: input.counter_id }),
        },
      ),
    );
  }

  @Post('mfa/totp/enroll')
  @HttpCode(200)
  async enrollTotp(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = enrollSchema.parse(body);
    return success(request, await this.mfa.enrollTotp(request.actor, key, input.label));
  }

  @Post('mfa/totp/confirm')
  @HttpCode(200)
  async confirmTotp(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = confirmSchema.parse(body);
    return success(
      request,
      await this.mfa.confirmTotp(request.actor, key, {
        factor_id: input.factor_id,
        challenge_id: input.challenge_id,
        challenge_token: input.challenge_token,
        code: input.code,
        expected_version: parseExpectedVersion(request, input.expected_version),
      }),
    );
  }

  @Post('mfa/recovery-codes/rotate')
  @HttpCode(200)
  async rotateRecoveryCodes(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.mfa.rotateRecoveryCodes(
        request.actor,
        key,
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }

  @Post('mfa/:factorId/deactivate')
  @HttpCode(200)
  async deactivateMfa(
    @Req() request: AuthenticatedRequest,
    @Param('factorId') factorId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.mfa.deactivate(
        request.actor,
        key,
        z.string().uuid().parse(factorId),
        parseExpectedVersion(request, input.expected_version),
      ),
    );
  }

  @Get('sessions')
  async sessions(@Req() request: AuthenticatedRequest) {
    return success(request, await this.auth.listSessions(request.actor));
  }

  @Post('sessions/:sessionId/revoke')
  @HttpCode(200)
  async revokeSession(
    @Req() request: AuthenticatedRequest,
    @Param('sessionId') sessionId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = versionSchema.parse(body);
    return success(
      request,
      await this.auth.revokeOwnedSession(
        request.actor,
        z.string().uuid().parse(sessionId),
        parseExpectedVersion(request, input.expected_version),
        key,
      ),
    );
  }
}
