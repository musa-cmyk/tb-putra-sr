import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { StockLocationController } from './stock-location.controller.js';
import { StockLocationService } from './stock-location.service.js';
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  controllers: [StockLocationController],
  providers: [StockLocationService],
})
export class StockLocationsModule {}
