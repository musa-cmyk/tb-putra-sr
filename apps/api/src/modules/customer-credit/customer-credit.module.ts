import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { CustomerCreditController } from './customer-credit.controller.js';
import { CustomerCreditService } from './customer-credit.service.js';

// CRD-01a: customer credit profiles (Owner decisions CR-01, CR-03, CR-04).
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  providers: [CustomerCreditService],
  controllers: [CustomerCreditController],
  exports: [CustomerCreditService],
})
export class CustomerCreditModule {}
