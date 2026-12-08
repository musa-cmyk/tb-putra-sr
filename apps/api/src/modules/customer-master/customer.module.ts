import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { CustomerController, CustomerTypeController } from './customer.controller.js';
import {
  CustomerContactController,
  CustomerAddressController,
  CustomerChildrenController,
} from './customer-children.controller.js';
import { CustomerMasterService } from './customer.service.js';
@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  controllers: [
    CustomerController,
    CustomerTypeController,
    CustomerContactController,
    CustomerAddressController,
    CustomerChildrenController,
  ],
  providers: [CustomerMasterService],
  // IMP-01: the template import commits customers through this service.
  exports: [CustomerMasterService],
})
export class CustomerMasterModule {}
