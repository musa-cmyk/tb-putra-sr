import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryPostingService } from './inventory-posting.service.js';
import { StockAdjustmentApprovalAdapter } from './stock-adjustment-approval.adapter.js';
import { StockAdjustmentController } from './stock-adjustment.controller.js';
import { StockAdjustmentService } from './stock-adjustment.service.js';
import { StockOpnameApprovalAdapter } from './stock-opname-approval.adapter.js';
import { StockOpnameController } from './stock-opname.controller.js';
import { StockOpnameService } from './stock-opname.service.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule, ApprovalsModule],
  controllers: [StockAdjustmentController, StockOpnameController],
  providers: [
    InventoryPostingService,
    StockAdjustmentService,
    StockAdjustmentApprovalAdapter,
    StockOpnameService,
    StockOpnameApprovalAdapter,
  ],
  exports: [InventoryPostingService, StockAdjustmentService, StockOpnameService],
})
export class InventoryModule {}
