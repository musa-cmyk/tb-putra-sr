import { Module } from '@nestjs/common';
import { AuthenticationModule } from '../authentication/authentication.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ContextService } from './context.service.js';
import { MeController } from './me.controller.js';
import {
  BranchReadController,
  WarehouseReadController,
  CounterReadController,
} from './organization-read.controller.js';
import { OrganizationReadService } from './organization-read.service.js';
import { OrganizationNameService } from './organization-name.service.js';
import { OrganizationNameController } from './organization-name.controller.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { OrganizationCreationController } from './organization-creation.controller.js';
import { OrganizationCreationService } from './organization-creation.service.js';
import {
  BranchCreationAdapter,
  WarehouseCreationAdapter,
  CounterCreationAdapter,
} from './organization-creation.adapter.js';
import { OrganizationDeactivationController } from './organization-deactivation.controller.js';
import { OrganizationDeactivationService } from './organization-deactivation.service.js';
import { OrganizationDependenciesService } from './organization-dependencies.service.js';
import {
  BranchDeactivationAdapter,
  WarehouseDeactivationAdapter,
  CounterDeactivationAdapter,
} from './organization-deactivation.adapter.js';

@Module({
  imports: [AuthenticationModule, IdentityAccessModule, ControlPlaneModule, ApprovalsModule],
  controllers: [
    MeController,
    BranchReadController,
    WarehouseReadController,
    CounterReadController,
    OrganizationNameController,
    OrganizationCreationController,
    OrganizationDeactivationController,
  ],
  providers: [
    ContextService,
    OrganizationReadService,
    OrganizationNameService,
    OrganizationCreationService,
    BranchCreationAdapter,
    WarehouseCreationAdapter,
    CounterCreationAdapter,
    OrganizationDeactivationService,
    OrganizationDependenciesService,
    BranchDeactivationAdapter,
    WarehouseDeactivationAdapter,
    CounterDeactivationAdapter,
  ],
  exports: [ContextService],
})
export class OrganizationContextModule {}
