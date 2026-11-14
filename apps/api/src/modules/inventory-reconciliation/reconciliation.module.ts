import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { InventoryReconciliationController } from './reconciliation.controller.js';
import { InventoryReconciliationService } from './reconciliation.service.js';
import { InventoryReconciliationReader } from './reconciliation.reader.js';
import {
  InventoryReconciliationReports,
  reconciliationReportDefinition,
} from './reconciliation-report.service.js';
import { PrivateReconciliationReportFiles } from './reconciliation-report.files.js';
import { ReportRegistry, type ReportDefinition } from '../files-reporting/report-registry.js';
import {
  InventoryReconciliationRuntime,
  PrivateReconciliationFiles,
} from './reconciliation.runtime.js';

export const INVENTORY_RECONCILIATION_REPORT = Symbol('INVENTORY_RECONCILIATION_REPORT');
// Deliberately NOT imported by AppModule, no cron/resume/environment enable switch.
// Report/private-file handler is opt-in composition only. The existing dispatcher
// accepts it optionally; no application module imports/provides this handler.
@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  controllers: [InventoryReconciliationController],
  providers: [
    InventoryReconciliationRuntime,
    PrivateReconciliationFiles,
    InventoryReconciliationReader,
    InventoryReconciliationService,
    PrivateReconciliationReportFiles,
    InventoryReconciliationReports,
    {
      provide: INVENTORY_RECONCILIATION_REPORT,
      inject: [InventoryReconciliationService, PrivateReconciliationReportFiles],
      useFactory: reconciliationReportDefinition,
    },
    {
      provide: ReportRegistry,
      inject: [INVENTORY_RECONCILIATION_REPORT],
      useFactory: (definition: ReportDefinition) => new ReportRegistry([definition]),
    },
  ],
  exports: [
    InventoryReconciliationService,
    InventoryReconciliationReports,
    INVENTORY_RECONCILIATION_REPORT,
    ReportRegistry,
  ],
})
export class InventoryReconciliationModule {}
