import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

@Module({
  providers: [AuditService, IdempotencyService, OutboxService],
  exports: [AuditService, IdempotencyService, OutboxService],
})
export class ControlPlaneModule {}
