import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { DeliveryReadController } from './delivery-read.controller.js';
import { DeliveryReadService } from './delivery-read.service.js';

@Module({
  imports: [IdentityAccessModule],
  controllers: [DeliveryReadController],
  providers: [DeliveryReadService],
})
export class DeliveryModule {}
