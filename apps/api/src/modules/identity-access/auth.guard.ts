import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AppError, type AuthenticatedRequest } from '../../common/contracts.js';
import { IS_PUBLIC, REQUIRED_PERMISSION, REQUIRE_COMPANY_HEADER } from '../../common/decorators.js';
import { AuthService } from '../authentication/auth.service.js';
import { AccessPolicyService } from './access-policy.service.js';

@Injectable()
export class AuthenticationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer '))
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication required');
    (request as AuthenticatedRequest).actor = await this.auth.validateAccessToken(
      authorization.slice(7),
      request.id,
    );
    return true;
  }
}

@Injectable()
export class AuthorizationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const actor = request.actor;
    if (
      this.reflector.getAllAndOverride<boolean>(REQUIRE_COMPANY_HEADER, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      const selectedCompany = request.headers['x-company-id'];
      if (selectedCompany !== actor.companyId || !(await this.access.hasCompanyScope(actor))) {
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Resource is outside the effective scope');
      }
    }
    const permission = this.reflector.getAllAndOverride<string>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (permission && !(await this.access.hasPermission(actor, permission))) {
      throw new AppError(403, 'FORBIDDEN', 'Permission is required');
    }
    return true;
  }
}
