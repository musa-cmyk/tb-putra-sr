import { Controller, Get, Inject } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { Public } from '../../common/decorators.js';
import { AppError } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';

@Controller('health')
@Public()
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await sql`SELECT 1`.execute(this.db);
      return { status: 'ok', dependencies: { database: 'ok' } };
    } catch {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Service is not ready', true);
    }
  }
}
