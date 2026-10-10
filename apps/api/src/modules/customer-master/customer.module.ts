import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { CustomerController, CustomerTypeController } from './customer.controller.js';
import { CustomerMasterService } from './customer.service.js';
@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  controllers: [CustomerController, CustomerTypeController],
  providers: [CustomerMasterService],
})
export class CustomerMasterModule {}
