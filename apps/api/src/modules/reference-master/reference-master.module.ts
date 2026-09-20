import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import {
  BrandsController,
  CategoriesController,
  UnitsController,
} from './reference-master.controller.js';
import { ReferenceMasterService } from './reference-master.service.js';
import { ProductsController, SkusController } from './product-sku.controller.js';
import { ProductSkuService } from './product-sku.service.js';

@Module({
  imports: [ControlPlaneModule],
  controllers: [
    CategoriesController,
    BrandsController,
    UnitsController,
    ProductsController,
    SkusController,
  ],
  providers: [ReferenceMasterService, ProductSkuService],
})
export class ReferenceMasterModule {}
