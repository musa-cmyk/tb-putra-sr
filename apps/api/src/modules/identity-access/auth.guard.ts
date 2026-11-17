import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Database } from '@tbpsr/database';
import type { FastifyRequest } from 'fastify';
import { AppError, type AuthenticatedRequest } from '../../common/contracts.js';
import { IS_PUBLIC, REQUIRED_PERMISSION, REQUIRE_COMPANY_HEADER } from '../../common/decorators.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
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
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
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
    const companyContext = this.reflector.getAllAndOverride<boolean | 'BRANCH_CONTEXT'>(
      REQUIRE_COMPANY_HEADER,
      [context.getHandler(), context.getClass()],
    );
    if (companyContext) {
      const selectedCompany = request.headers['x-company-id'];
      const inScope =
        companyContext === 'BRANCH_CONTEXT'
          ? await this.access.hasSelectedContextScope(actor)
          : await this.access.hasCompanyScope(actor);
      if (selectedCompany !== actor.companyId || !inScope) {
        await this.auditDenial(request, 'SCOPE_FORBIDDEN');
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Resource is outside the effective scope');
      }
    }
    const permission = this.reflector.getAllAndOverride<string>(REQUIRED_PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (permission && !(await this.access.hasPermission(actor, permission))) {
      await this.auditDenial(request, 'FORBIDDEN', permission);
      throw new AppError(403, 'FORBIDDEN', 'Permission is required');
    }
    return true;
  }

  private async auditDenial(
    request: AuthenticatedRequest,
    reason: 'FORBIDDEN' | 'SCOPE_FORBIDDEN',
    permission?: string,
  ): Promise<void> {
    await this.db.transaction().execute((trx) =>
      this.audit.append(trx, {
        companyId: request.actor.companyId,
        actorUserId: request.actor.userId,
        actorType: 'USER',
        action: 'security.authorization.denied',
        entityType: 'user',
        entityId: request.actor.userId,
        requestId: request.id,
        after: {
          reason,
          permission: permission ?? null,
          method: request.method,
          route: request.routeOptions.url,
        },
      }),
    );
  }
}
