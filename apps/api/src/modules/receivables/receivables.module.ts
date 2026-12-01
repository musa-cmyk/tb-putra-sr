import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ReceivablesController } from './receivables.controller.js';
import { ReceivableAgingService } from './receivable-aging.service.js';

// CRD-01c: receivable aging (PAY-07) and customer sub-ledger (PAY-08), read only.
@Module({
  imports: [IdentityAccessModule],
  providers: [ReceivableAgingService],
  controllers: [ReceivablesController],
})
export class ReceivablesModule {}
