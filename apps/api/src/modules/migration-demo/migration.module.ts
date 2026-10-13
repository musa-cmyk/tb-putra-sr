import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ReferenceMasterModule } from '../reference-master/reference-master.module.js';
import { DemoFilesRuntime } from './demo-files.runtime.js';
import { MigrationApprovalAdapter } from './migration-approval.adapter.js';
import {
  DemoAttachmentsController,
  DemoReportsController,
  MigrationDemoController,
} from './migration.controller.js';
import { MigrationDemoService } from './migration.service.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule, ApprovalsModule, ReferenceMasterModule],
  controllers: [MigrationDemoController, DemoAttachmentsController, DemoReportsController],
  providers: [DemoFilesRuntime, MigrationDemoService, MigrationApprovalAdapter],
})
export class MigrationDemoModule {}
