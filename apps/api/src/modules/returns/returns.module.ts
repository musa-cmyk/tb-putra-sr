import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { SalesReturnAdapter } from './sales-return.adapter.js';
import { SalesReturnController } from './sales-return.controller.js';
import { SalesReturnService } from './sales-return.service.js';
import { SalesReturnReceiveService } from './sales-return-receive.service.js';
import { SalesReturnSettleService } from './sales-return-settle.service.js';
import { SalesReturnRefundService } from './sales-return-refund.service.js';
import { SalesReturnRefundAdapter } from './sales-return-refund.adapter.js';
import { ReturnFeeController } from './return-fee.controller.js';
import { ReturnFeeService } from './return-fee.service.js';

// RET: sales returns (request + Pemeriksa approval, receipt with sorting, then settlement in cash or, RFD-01, by approved transfer).
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, ApprovalsModule, InventoryModule],
  controllers: [SalesReturnController, ReturnFeeController],
  providers: [
    SalesReturnService,
    SalesReturnReceiveService,
    SalesReturnSettleService,
    SalesReturnRefundService,
    ReturnFeeService,
    DocumentNumberService,
    {
      provide: SalesReturnAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesReturnService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesReturnService) =>
        new SalesReturnAdapter(registry, service),
    },
    {
      provide: SalesReturnRefundAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesReturnRefundService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesReturnRefundService) =>
        new SalesReturnRefundAdapter(registry, service),
    },
  ],
})
export class ReturnsModule {}
