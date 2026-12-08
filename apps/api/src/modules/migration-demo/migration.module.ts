import { Module } from '@nestjs/common';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ReferenceMasterModule } from '../reference-master/reference-master.module.js';
import { TemplateImportModule } from '../template-import/template-import.module.js';
import { DemoFilesRuntime } from './demo-files.runtime.js';
import { MigrationApprovalAdapter } from './migration-approval.adapter.js';
import {
  DemoAttachmentsController,
  DemoReportsController,
  MigrationDemoController,
} from './migration.controller.js';
import { MigrationDemoService } from './migration.service.js';
import { StockFilesRuntime } from '../stock-demo-report/stock-files.runtime.js';
import { StockReportService } from '../stock-demo-report/stock-report.service.js';
import { ReportDispatcherService } from '../stock-demo-report/report-dispatcher.service.js';

@Module({
  imports: [
    ControlPlaneModule,
    IdentityAccessModule,
    ApprovalsModule,
    ReferenceMasterModule,
    TemplateImportModule,
  ],
  controllers: [MigrationDemoController, DemoAttachmentsController, DemoReportsController],
  providers: [
    DemoFilesRuntime,
    MigrationDemoService,
    MigrationApprovalAdapter,
    { provide: StockFilesRuntime, useFactory: () => new StockFilesRuntime() },
    StockReportService,
    ReportDispatcherService,
  ],
})
export class MigrationDemoModule {}
