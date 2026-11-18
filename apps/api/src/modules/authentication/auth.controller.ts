import { Body, Controller, Headers, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../../common/decorators.js';
import { AppError, success, type ActorContext } from '../../common/contracts.js';
import { HostnameResolutionService } from '../hostname-resolution/hostname-resolution.service.js';
import { AuthTransportService, CSRF_COOKIE, REFRESH_COOKIE } from './auth-transport.service.js';
import { AuthService } from './auth.service.js';
import { PasswordChangeService } from './password-change.service.js';
import { PasswordResetService } from './password-reset.service.js';

const loginSchema = z
  .object({
    username: z.string().trim().min(1).max(96),
    password: z.string().min(1).max(1024),
    client_type: z.enum(['OPERATIONS_WEB', 'POS_WEB', 'DRIVER_WEB']),
    client_name: z.string().trim().min(1).max(160).optional(),
    remember_device: z.boolean().optional(),
  })
  .strict();

const mfaSchema = z
  .object({
    challenge_id: z.string().uuid(),
    challenge_token: z.string().min(32).max(1024),
    method: z.enum(['TOTP', 'RECOVERY']),
    code: z.string().min(6).max(64),
    remember_device: z.boolean().optional(),
  })
  .strict();

const emptySchema = z.object({}).strict().optional();

const forgotSchema = z.object({ identifier: z.string().trim().min(1).max(160) }).strict();
const resetSchema = z
  .object({
    identifier: z.string().trim().min(1).max(160),
    code: z.string().trim().min(1).max(12),
    new_password: z.string().min(1).max(1024),
  })
  .strict();

const passwordChangeSchema = z
  .object({
    username: z.string().trim().min(1).max(96),
    current_password: z.string().min(1).max(1024),
    new_password: z.string().min(1).max(1024),
  })
  .strict();

@Controller('auth')
@Public()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly transport: AuthTransportService,
    private readonly hostnames: HostnameResolutionService,
    private readonly passwords: PasswordChangeService,
    private readonly resets: PasswordResetService,
  ) {}

  // PWD-02: ask for a reset code by email; the answer never reveals whether the account exists.
  @Post('password/forgot')
  @HttpCode(202)
  async forgotPassword(
    @Req() request: FastifyRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    this.transport.assertTrustedBrowserRequest(request, false);
    const tenant = await this.hostnames.fromTrustedRequest(request, 'OPERATIONS');
    const input = forgotSchema.parse(body);
    return success(
      request,
      await this.resets.request(tenant.company_id, request.id, request.ip, key, input.identifier),
    );
  }

  // PWD-02: set a new password with the emailed code; no session is issued here.
  @Post('password/reset')
  @HttpCode(200)
  async resetPassword(
    @Req() request: FastifyRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    this.transport.assertTrustedBrowserRequest(request, false);
    const tenant = await this.hostnames.fromTrustedRequest(request, 'OPERATIONS');
    const input = resetSchema.parse(body);
    return success(
      request,
      await this.resets.reset(tenant.company_id, request.id, request.ip, key, input),
    );
  }

  // DEMO-B1: replace a temporary password; no session is issued here, the client signs in next.
  @Post('password/change-required')
  @HttpCode(200)
  async changeRequiredPassword(
    @Req() request: FastifyRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    this.transport.assertTrustedBrowserRequest(request, false);
    const tenant = await this.hostnames.fromTrustedRequest(request, 'OPERATIONS');
    const input = passwordChangeSchema.parse(body);
    return success(
      request,
      await this.passwords.changeRequired(tenant.company_id, request.id, request.ip, key, input),
    );
  }

  @Post('login')
  async login(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    this.transport.assertTrustedBrowserRequest(request, false);
    const tenant = await this.hostnames.fromTrustedRequest(request, 'OPERATIONS');
    const input = loginSchema.parse(body);
    const result = await this.auth.login(tenant.company_id, request.id, request.ip, key, {
      username: input.username,
      password: input.password,
      client_type: input.client_type,
      ...(input.client_name ? { client_name: input.client_name } : {}),
    });
    if (result.status === 200 && result.refreshToken && result.csrfToken) {
      this.transport.setSessionCookies(
        reply,
        result.refreshToken,
        result.csrfToken,
        result.data.refresh_expires_at as string,
        input.remember_device ?? true,
      );
    }
    reply.status(result.status);
    return success(request, result.data);
  }

  @Post('mfa/verify')
  async verifyMfa(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    this.transport.assertTrustedBrowserRequest(request, false);
    const tenant = await this.hostnames.fromTrustedRequest(request, 'OPERATIONS');
    const { remember_device: remember, ...mfaInput } = mfaSchema.parse(body);
    const result = await this.auth.verifyMfa(tenant.company_id, request.id, key, mfaInput);
    if (result.status === 200 && result.refreshToken && result.csrfToken) {
      this.transport.setSessionCookies(
        reply,
        result.refreshToken,
        result.csrfToken,
        result.data.refresh_expires_at as string,
        remember ?? true,
      );
    }
    reply.status(result.status);
    return success(request, result.data);
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    emptySchema.parse(body);
    this.transport.assertTrustedBrowserRequest(request, true);
    const refreshToken = request.cookies[REFRESH_COOKIE];
    const csrfToken = request.cookies[CSRF_COOKIE];
    if (!refreshToken || !csrfToken)
      throw new AppError(401, 'AUTH_REFRESH_INVALID', 'Refresh token is invalid');
    const result = await this.auth.refresh(refreshToken, csrfToken, key, request.id);
    if (result.status !== 200 || !result.refreshToken)
      throw new AppError(401, 'AUTH_REFRESH_INVALID', 'Refresh token is invalid');
    this.transport.setSessionCookies(
      reply,
      result.refreshToken,
      result.csrfToken ?? csrfToken,
      result.data.refresh_expires_at as string,
      this.transport.persistentFrom(request),
    );
    return success(request, result.data);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<void> {
    emptySchema.parse(body);
    const refreshToken = request.cookies[REFRESH_COOKIE];
    if (refreshToken) this.transport.assertTrustedBrowserRequest(request, true);
    let actor: ActorContext | undefined;
    const authorization = request.headers.authorization;
    if (authorization?.startsWith('Bearer ')) {
      try {
        actor = await this.auth.validateAccessToken(authorization.slice(7), request.id);
      } catch {
        actor = undefined;
      }
    }
    await this.auth.logout({
      ...(actor ? { actor } : {}),
      ...(refreshToken ? { refreshToken } : {}),
      idempotencyKey: key ?? request.id,
      requestId: request.id,
    });
    this.transport.clearSessionCookies(reply);
    reply.status(204);
  }
}
