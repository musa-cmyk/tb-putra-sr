import { Module } from '@nestjs/common';
import { createMigrationVerifier } from '@tbpsr/database';
import { HealthController, MIGRATION_READINESS_VERIFIER } from './health.controller.js';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: MIGRATION_READINESS_VERIFIER,
      useFactory: createMigrationVerifier,
    },
  ],
})
export class HealthModule {}
