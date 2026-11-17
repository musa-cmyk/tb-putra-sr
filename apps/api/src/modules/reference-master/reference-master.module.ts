import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import {
  BrandsController,
  CategoriesController,
  UnitsController,
} from './reference-master.controller.js';
import { ReferenceMasterService } from './reference-master.service.js';
import { ProductsController, SkusController } from './product-sku.controller.js';
import { ProductSkuService } from './product-sku.service.js';
import { ProductImageService } from './product-image.service.js';
import {
  SkuUnitLineageController,
  SkuUnitRevisionController,
} from './sku-unit-conversion.controller.js';
import { SkuUnitConversionService } from './sku-unit-conversion.service.js';
import { SkuUnitApprovalAdapter } from './sku-unit-approval.adapter.js';
import {
  BarcodeLookupController,
  SkuBarcodeController,
  SkuUnitBarcodeController,
} from './barcode.controller.js';
import { BarcodeService } from './barcode.service.js';

@Module({
  imports: [ControlPlaneModule, ApprovalsModule],
  controllers: [
    CategoriesController,
    BrandsController,
    UnitsController,
    ProductsController,
    SkusController,
    SkuUnitLineageController,
    SkuUnitRevisionController,
    SkuBarcodeController,
    SkuUnitBarcodeController,
    BarcodeLookupController,
  ],
  providers: [
    ReferenceMasterService,
    ProductSkuService,
    ProductImageService,
    SkuUnitConversionService,
    SkuUnitApprovalAdapter,
    BarcodeService,
  ],
  exports: [ProductSkuService],
})
export class ReferenceMasterModule {}
