import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import { loadServerConfig, type ServerConfig } from '@tbpsr/config';
import type { Pool } from 'pg';
import { DATABASE, DATABASE_POOL, SERVER_CONFIG } from './tokens.js';

class DatabaseShutdown implements OnApplicationShutdown {
  constructor(@Inject(DATABASE_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    { provide: SERVER_CONFIG, useFactory: (): ServerConfig => loadServerConfig() },
    {
      provide: DATABASE_POOL,
      inject: [SERVER_CONFIG],
      useFactory: (config: ServerConfig): Pool => createPool(config.databaseUrl),
    },
    {
      provide: DATABASE,
      inject: [DATABASE_POOL],
      useFactory: (pool: Pool): Database => createDatabase(pool),
    },
    DatabaseShutdown,
  ],
  exports: [SERVER_CONFIG, DATABASE_POOL, DATABASE],
})
export class InfrastructureModule {}
