import { Inject, Injectable } from '@nestjs/common';
import type { ServerConfig } from '@tbpsr/config';
import { constantTimeEqual, hmacHex } from '@tbpsr/security';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../common/contracts.js';
import { SERVER_CONFIG } from '../../infrastructure/tokens.js';

export const REFRESH_COOKIE = '__Host-tbpsr_refresh';
export const CSRF_COOKIE = '__Host-tbpsr_csrf';

@Injectable()
export class AuthTransportService {
  constructor(@Inject(SERVER_CONFIG) private readonly config: ServerConfig) {}

  assertTrustedBrowserRequest(request: FastifyRequest, csrfRequired: boolean): void {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !this.config.allowedOrigins.includes(origin)) {
      throw new AppError(403, 'AUTH_CSRF_FAILED', 'Request origin could not be verified');
    }
    const fetchSite = request.headers['sec-fetch-site'];
    if (fetchSite !== undefined && fetchSite !== 'same-origin') {
      throw new AppError(403, 'AUTH_CSRF_FAILED', 'Request origin could not be verified');
    }
    if (csrfRequired) {
      const cookie = request.cookies[CSRF_COOKIE];
      const header = request.headers['x-csrf-token'];
      if (
        typeof cookie !== 'string' ||
        typeof header !== 'string' ||
        !constantTimeEqual(cookie, header)
      ) {
        throw new AppError(403, 'AUTH_CSRF_FAILED', 'CSRF validation failed');
      }
    }
  }

  csrfHash(value: string): string {
    return hmacHex(value, this.config.tokenHmac.key);
  }

  setSessionCookies(
    reply: FastifyReply,
    refreshToken: string,
    csrfToken: string,
    expiresAt: string,
  ): void {
    const expires = new Date(expiresAt);
    reply.setCookie(REFRESH_COOKIE, refreshToken, {
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      expires,
    });
    reply.setCookie(CSRF_COOKIE, csrfToken, {
      secure: true,
      httpOnly: false,
      sameSite: 'strict',
      path: '/',
      expires,
    });
  }

  clearSessionCookies(reply: FastifyReply): void {
    const common = { secure: true, sameSite: 'strict' as const, path: '/' };
    reply.clearCookie(REFRESH_COOKIE, { ...common, httpOnly: true });
    reply.clearCookie(CSRF_COOKIE, { ...common, httpOnly: false });
  }
}
