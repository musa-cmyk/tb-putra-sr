import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryPostingService } from './inventory-posting.service.js';
import { StockAdjustmentApprovalAdapter } from './stock-adjustment-approval.adapter.js';
import { StockAdjustmentController } from './stock-adjustment.controller.js';
import { StockAdjustmentService } from './stock-adjustment.service.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule, ApprovalsModule],
  controllers: [StockAdjustmentController],
  providers: [InventoryPostingService, StockAdjustmentService, StockAdjustmentApprovalAdapter],
  exports: [InventoryPostingService, StockAdjustmentService],
})
export class InventoryModule {}
