import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { SalesReadService } from './sales-read.service.js';
import { SalesReadController } from './sales-read.controller.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { SalesDraftWriteService } from './sales-draft-write.service.js';
import { SalesDraftController } from './sales-draft.controller.js';
import { SalesPosLookupService } from './sales-pos-lookup.service.js';
import { SalesPosLookupController } from './sales-pos-lookup.controller.js';
@Module({
  imports: [IdentityAccessModule, PricingModule, ControlPlaneModule],
  controllers: [SalesReadController, SalesDraftController, SalesPosLookupController],
  providers: [
    SalesReadService,
    SalesDraftRuntime,
    SalesDraftWriteService,
    DocumentNumberService,
    SalesPosLookupService,
  ],
  exports: [SalesReadService, SalesDraftWriteService, SalesDraftRuntime],
})
export class SalesModule {}
