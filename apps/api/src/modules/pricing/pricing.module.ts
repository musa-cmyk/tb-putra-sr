import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { PricingResolverService } from './pricing-resolver.service.js';
import { PricingService } from './pricing.service.js';
import { PricingController } from './pricing.controller.js';
import { PricingApprovalAdapter } from './pricing-approval.adapter.js';
import {
  ManualPriceService,
  ManualPriceAuthorityProvider,
  ManualPriceDiscountProvider,
} from './manual-price.service.js';
@Module({
  imports: [ControlPlaneModule, IdentityAccessModule, ApprovalsModule],
  controllers: [PricingController],
  providers: [
    PricingService,
    PricingApprovalAdapter,
    PricingResolverService,
    ManualPriceService,
    ManualPriceAuthorityProvider,
    ManualPriceDiscountProvider,
  ],
  // IMP-02: the legacy product import drafts prices through PricingService.
  exports: [PricingResolverService, ManualPriceService, PricingService],
})
export class PricingModule {}
