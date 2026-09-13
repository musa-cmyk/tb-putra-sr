import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { HostnameAdministrationService } from './hostname-administration.service.js';

const createSchema = z
  .object({
    hostname: z.string().min(1).max(253),
    site_type: z.enum(['PUBLIC', 'OPERATIONS']),
    hostname_type: z.enum(['PRIMARY', 'ALIAS', 'STAGING']),
    redirect_to_primary: z.boolean().optional(),
    verification_method: z.enum(['DNS_TXT', 'MANAGED_DOMAIN', 'STAGING_SYSTEM']),
  })
  .strict();

const verifySchema = z
  .object({
    verification_token: z.string().min(32),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();

const revokeSchema = z
  .object({
    reason: z.string().min(3).max(160),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();

@Controller('publication/hostnames')
@RequirePermission('public.hostname.manage')
@RequireCompanyContext()
export class HostnameController {
  constructor(private readonly service: HostnameAdministrationService) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest) {
    return success(request, await this.service.list(request.actor.companyId));
  }

  @Post()
  async create(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const data = createSchema.parse(body);
    return success(
      request,
      await this.service.create(request.actor, key, {
        hostname: data.hostname,
        site_type: data.site_type,
        hostname_type: data.hostname_type,
        verification_method: data.verification_method,
        ...(data.redirect_to_primary === undefined
          ? {}
          : { redirect_to_primary: data.redirect_to_primary }),
      }),
    );
  }

  @Post(':hostnameId/verify')
  @HttpCode(200)
  async verify(
    @Req() request: AuthenticatedRequest,
    @Param('hostnameId') hostnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const data = verifySchema.parse(body);
    return success(
      request,
      await this.service.verify(
        request.actor,
        key,
        hostnameId,
        parseExpectedVersion(request, data.expected_version),
        data.verification_token,
      ),
    );
  }

  @Post(':hostnameId/revoke')
  @HttpCode(200)
  async revoke(
    @Req() request: AuthenticatedRequest,
    @Param('hostnameId') hostnameId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const data = revokeSchema.parse(body);
    return success(
      request,
      await this.service.revoke(
        request.actor,
        key,
        hostnameId,
        parseExpectedVersion(request, data.expected_version),
        data.reason,
      ),
    );
  }
}
