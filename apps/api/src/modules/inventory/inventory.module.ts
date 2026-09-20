import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { InventoryPostingService } from './inventory-posting.service.js';

@Module({
  imports: [ControlPlaneModule],
  providers: [InventoryPostingService],
  exports: [InventoryPostingService],
})
export class InventoryModule {}
