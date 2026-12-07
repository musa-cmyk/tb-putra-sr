import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { DeliveryDispatchController } from './delivery-dispatch.controller.js';
import { DeliveryCompletionController } from './delivery-completion.controller.js';
import { DeliveryCompletionService } from './delivery-completion.service.js';
import { DeliveryReturnController } from './delivery-return.controller.js';
import { DeliveryReturnService } from './delivery-return.service.js';
import { DeliveryDispatchService } from './delivery-dispatch.service.js';
import { DeliveryReadController } from './delivery-read.controller.js';
import { DeliveryReadService } from './delivery-read.service.js';
import { DeliveryOrderController } from './delivery-order.controller.js';
import { DeliveryOrderService } from './delivery-order.service.js';
import { DeliveryZoneController } from './delivery-zone.controller.js';
import { DeliveryZoneService } from './delivery-zone.service.js';

@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, InventoryModule],
  controllers: [
    DeliveryReadController,
    DeliveryOrderController,
    DeliveryDispatchController,
    DeliveryCompletionController,
    DeliveryReturnController,
    DeliveryZoneController,
  ],
  providers: [
    DeliveryReadService,
    DeliveryOrderService,
    DeliveryDispatchService,
    DeliveryCompletionService,
    DeliveryReturnService,
    DeliveryZoneService,
    DocumentNumberService,
  ],
})
export class DeliveryModule {}
