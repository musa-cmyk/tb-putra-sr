import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import {
  BrandsController,
  CategoriesController,
  UnitsController,
} from './reference-master.controller.js';
import { ReferenceMasterService } from './reference-master.service.js';

@Module({
  imports: [ControlPlaneModule],
  controllers: [CategoriesController, BrandsController, UnitsController],
  providers: [ReferenceMasterService],
})
export class ReferenceMasterModule {}
