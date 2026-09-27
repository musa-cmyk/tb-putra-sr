import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryPostingService } from './inventory-posting.service.js';
import { InventoryReadController } from './inventory-read.controller.js';
import { InventoryReadService } from './inventory-read.service.js';
import { StockAdjustmentApprovalAdapter } from './stock-adjustment-approval.adapter.js';
import { StockAdjustmentController } from './stock-adjustment.controller.js';
import { StockAdjustmentService } from './stock-adjustment.service.js';
import { StockOpnameApprovalAdapter } from './stock-opname-approval.adapter.js';
import { StockOpnameController } from './stock-opname.controller.js';
import { StockOpnameService } from './stock-opname.service.js';
import { StockTransferApprovalAdapter } from './stock-transfer-approval.adapter.js';
import { StockTransferController } from './stock-transfer.controller.js';
import { StockTransferDiscrepancyApprovalAdapter } from './stock-transfer-discrepancy-approval.adapter.js';
import { StockTransferService } from './stock-transfer.service.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule, ApprovalsModule],
  controllers: [
    StockAdjustmentController,
    StockOpnameController,
    StockTransferController,
    InventoryReadController,
  ],
  providers: [
    InventoryPostingService,
    InventoryReadService,
    StockAdjustmentService,
    StockAdjustmentApprovalAdapter,
    StockOpnameService,
    StockOpnameApprovalAdapter,
    StockTransferService,
    StockTransferApprovalAdapter,
    StockTransferDiscrepancyApprovalAdapter,
  ],
  exports: [
    InventoryPostingService,
    InventoryReadService,
    StockAdjustmentService,
    StockOpnameService,
    StockTransferService,
  ],
})
export class InventoryModule {}
