import { Module } from '@nestjs/common';
import { HostnameResolutionModule } from '../hostname-resolution/hostname-resolution.module.js';
import { PublicCatalogController } from './public-catalog.controller.js';
import { PublicCatalogService } from './public-catalog.service.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ProductPublicationService } from './product-publication.service.js';
import { BranchPublicationService } from './branch-publication.service.js';
import { BranchPublicationController } from './branch-publication.controller.js';
import {
  ProductPublicationController,
  SkuPublicationController,
} from './product-publication.controller.js';

@Module({
  imports: [HostnameResolutionModule, ControlPlaneModule, IdentityAccessModule],
  controllers: [
    PublicCatalogController,
    ProductPublicationController,
    SkuPublicationController,
    BranchPublicationController,
  ],
  providers: [PublicCatalogService, ProductPublicationService, BranchPublicationService],
  exports: [PublicCatalogService],
})
export class PublicCatalogModule {}
