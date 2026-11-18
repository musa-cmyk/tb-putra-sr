import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import { constantTimeEqual, hmacHex } from '@tbpsr/security';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../common/contracts.js';
import { SERVER_CONFIG } from '../../infrastructure/tokens.js';

export const REFRESH_COOKIE = '__Host-tbpsr_refresh';
export const CSRF_COOKIE = '__Host-tbpsr_csrf';
// LOGIN-02 (Owner request 2026-11-18): "Ingat saya". '0' keeps the session cookies browser-only
// (gone when the browser closes); anything else keeps today's persistent cookies. It only
// changes how long this browser keeps its own cookies; server idle/absolute limits still apply.
export const PERSIST_COOKIE = '__Host-tbpsr_persist';

@Injectable()
export class AuthTransportService {
  constructor(@Inject(SERVER_CONFIG) private readonly config: ApiConfig) {}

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

  /** Whether the current browser asked to stay signed in (default: yes, as before). */
  persistentFrom(request: FastifyRequest): boolean {
    return request.cookies[PERSIST_COOKIE] !== '0';
  }

  setSessionCookies(
    reply: FastifyReply,
    refreshToken: string,
    csrfToken: string,
    expiresAt: string,
    persistent = true,
  ): void {
    const lifetime = persistent ? { expires: new Date(expiresAt) } : {};
    reply.setCookie(REFRESH_COOKIE, refreshToken, {
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      ...lifetime,
    });
    reply.setCookie(CSRF_COOKIE, csrfToken, {
      secure: true,
      httpOnly: false,
      sameSite: 'strict',
      path: '/',
      ...lifetime,
    });
    reply.setCookie(PERSIST_COOKIE, persistent ? '1' : '0', {
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      ...lifetime,
    });
  }

  clearSessionCookies(reply: FastifyReply): void {
    const common = { secure: true, sameSite: 'strict' as const, path: '/' };
    reply.clearCookie(REFRESH_COOKIE, { ...common, httpOnly: true });
    reply.clearCookie(CSRF_COOKIE, { ...common, httpOnly: false });
    reply.clearCookie(PERSIST_COOKIE, { ...common, httpOnly: true });
  }
}
