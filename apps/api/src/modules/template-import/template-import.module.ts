import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { CustomerMasterModule } from '../customer-master/customer.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { PurchasingModule } from '../purchasing/purchasing.module.js';
import { ReferenceMasterModule } from '../reference-master/reference-master.module.js';
import { TemplateImportApprovalAdapter } from './template-import.adapter.js';
import { TemplateImportController } from './template-import.controller.js';
import { TemplateImportService } from './template-import.service.js';

// IMP-01: legacy import from the store's CSV templates (routes live on /migration-batches).
@Module({
  imports: [
    ControlPlaneModule,
    IdentityAccessModule,
    ApprovalsModule,
    CustomerMasterModule,
    ReferenceMasterModule,
    PricingModule,
    InventoryModule,
    PurchasingModule,
  ],
  controllers: [TemplateImportController],
  providers: [
    TemplateImportService,
    {
      provide: TemplateImportApprovalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, TemplateImportService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: TemplateImportService) =>
        new TemplateImportApprovalAdapter(registry, service),
    },
  ],
  exports: [TemplateImportService],
})
export class TemplateImportModule {}
