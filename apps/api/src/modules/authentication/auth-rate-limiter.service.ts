import { Inject, Injectable } from '@nestjs/common';
import type { ServerConfig } from '@tbpsr/config';
import { hmacHex } from '@tbpsr/security';
import { AppError } from '../../common/contracts.js';
import { SERVER_CONFIG } from '../../infrastructure/tokens.js';

interface WindowCounter {
  count: number;
  resetsAt: number;
}

@Injectable()
export class AuthRateLimiter {
  private readonly counters = new Map<string, WindowCounter>();

  constructor(@Inject(SERVER_CONFIG) private readonly config: ServerConfig) {
    if (config.appEnv === 'production') {
      throw new Error('Production distributed authentication rate-limit store remains CONFIG/TBD');
    }
  }

  checkLogin(username: string, source: string): void {
    const userKey = this.key(`login-user:${username.toLowerCase()}:${source}`);
    const sourceKey = this.key(`login-source:${source}`);
    this.assertBelow(userKey, 5);
    this.consume(sourceKey, 30, 15 * 60_000);
  }

  recordLoginFailure(username: string, source: string): void {
    this.consume(this.key(`login-user:${username.toLowerCase()}:${source}`), 5, 15 * 60_000);
  }

  clearLoginFailures(username: string, source: string): void {
    this.counters.delete(this.key(`login-user:${username.toLowerCase()}:${source}`));
  }

  checkRefresh(sessionOrTokenHash: string): void {
    this.consume(this.key(`refresh:${sessionOrTokenHash}`), 10, 60_000);
  }

  checkMfa(userId: string): void {
    this.consume(this.key(`mfa:${userId}`), 10, 15 * 60_000);
  }

  checkSensitive(userId: string): void {
    this.consume(this.key(`sensitive:${userId}`), 5, 60 * 60_000);
  }

  private key(value: string): string {
    return hmacHex(value, this.config.tokenHmac.key);
  }

  private consume(key: string, limit: number, windowMs: number): void {
    const now = Date.now();
    const current = this.counters.get(key);
    const next =
      !current || current.resetsAt <= now
        ? { count: 1, resetsAt: now + windowMs }
        : { count: current.count + 1, resetsAt: current.resetsAt };
    this.counters.set(key, next);
    if (next.count > limit) {
      throw new AppError(429, 'AUTH_RATE_LIMITED', 'Authentication rate limit exceeded', true);
    }
  }

  private assertBelow(key: string, limit: number): void {
    const current = this.counters.get(key);
    if (!current) return;
    if (current.resetsAt <= Date.now()) {
      this.counters.delete(key);
      return;
    }
    if (current.count >= limit) {
      throw new AppError(429, 'AUTH_RATE_LIMITED', 'Authentication rate limit exceeded', true);
    }
  }
}
