import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { SalesReturnAdapter } from './sales-return.adapter.js';
import { SalesReturnController } from './sales-return.controller.js';
import { SalesReturnService } from './sales-return.service.js';

// RET: sales returns (request + Pemeriksa approval first; receipt and settlement follow).
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, ApprovalsModule],
  controllers: [SalesReturnController],
  providers: [
    SalesReturnService,
    DocumentNumberService,
    {
      provide: SalesReturnAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesReturnService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesReturnService) =>
        new SalesReturnAdapter(registry, service),
    },
  ],
})
export class ReturnsModule {}
