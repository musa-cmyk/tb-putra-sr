import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { DeliveryReadController } from './delivery-read.controller.js';
import { DeliveryReadService } from './delivery-read.service.js';
import { DeliveryOrderController } from './delivery-order.controller.js';
import { DeliveryOrderService } from './delivery-order.service.js';

@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  controllers: [DeliveryReadController, DeliveryOrderController],
  providers: [DeliveryReadService, DeliveryOrderService, DocumentNumberService],
})
export class DeliveryModule {}
