import { Module } from '@nestjs/common';
import { HostnameResolutionModule } from '../hostname-resolution/hostname-resolution.module.js';
import { PublicCatalogController } from './public-catalog.controller.js';
import { PublicCatalogService } from './public-catalog.service.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ProductPublicationService } from './product-publication.service.js';
import { BranchPublicationService } from './branch-publication.service.js';
import { BranchPublicationController } from './branch-publication.controller.js';
import { SitePublicationController } from './site-publication.controller.js';
import { SitePublicationService } from './site-publication.service.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { SiteApprovalAdapter } from './site-approval.adapter.js';
import { SiteApprovalRequestService } from './site-approval-request.service.js';
import {
  CatalogPublicationController,
  ProductPublicationController,
  SkuPublicationController,
} from './product-publication.controller.js';

@Module({
  imports: [HostnameResolutionModule, ControlPlaneModule, IdentityAccessModule, ApprovalsModule],
  controllers: [
    PublicCatalogController,
    ProductPublicationController,
    CatalogPublicationController,
    SkuPublicationController,
    BranchPublicationController,
    SitePublicationController,
  ],
  providers: [
    PublicCatalogService,
    ProductPublicationService,
    BranchPublicationService,
    SitePublicationService,
    SiteApprovalAdapter,
    SiteApprovalRequestService,
  ],
  exports: [PublicCatalogService],
})
export class PublicCatalogModule {}
