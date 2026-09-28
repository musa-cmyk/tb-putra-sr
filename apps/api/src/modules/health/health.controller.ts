import { Controller, Get, Inject } from '@nestjs/common';
import type { MigrationVerifier } from '@tbpsr/database';
import type { Pool } from 'pg';
import { Public } from '../../common/decorators.js';
import { AppError } from '../../common/contracts.js';
import { DATABASE_POOL } from '../../infrastructure/tokens.js';

export const MIGRATION_READINESS_VERIFIER = Symbol('MIGRATION_READINESS_VERIFIER');
const READINESS_TIMEOUT_MS = 2_000;

@Controller('health')
@Public()
export class HealthController {
  constructor(
    @Inject(DATABASE_POOL) private readonly pool: Pool,
    @Inject(MIGRATION_READINESS_VERIFIER)
    private readonly verifyMigrations: MigrationVerifier,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    let timeout: NodeJS.Timeout | undefined;
    try {
      const check = (async () => {
        await this.pool.query('SELECT 1');
        await this.verifyMigrations(this.pool);
      })();
      await Promise.race([
        check,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Readiness verification timed out')),
            READINESS_TIMEOUT_MS,
          );
        }),
      ]);
      return { status: 'ok', dependencies: { database: 'ok', migrations: 'ok' } };
    } catch {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Service is not ready', true);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
