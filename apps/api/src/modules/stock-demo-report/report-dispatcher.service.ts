import { Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import type { ActorContext } from '../../common/contracts.js';
import { MigrationDemoService } from '../migration-demo/migration.service.js';
import { reportCommand } from '../migration-demo/migration.schemas.js';
import { stockCommand, STOCK_REPORT } from './stock-report.schemas.js';
import { StockReportService } from './stock-report.service.js';
import {
  InventoryReconciliationReports,
  reconciliationReportCommand,
} from '../inventory-reconciliation/reconciliation-report.service.js';
import { REPORT_CODE } from '../inventory-reconciliation/reconciliation.schemas.js';
import { AppError } from '../../common/contracts.js';
const command = z.union([reportCommand, stockCommand, reconciliationReportCommand]);
@Injectable()
export class ReportDispatcherService {
  constructor(
    readonly migration: MigrationDemoService,
    readonly stock: StockReportService,
    @Optional() readonly reconciliation?: InventoryReconciliationReports,
  ) {}
  async catalog(actor: ActorContext) {
    const items = this.migration.files.enabled ? await this.migration.catalog(actor) : [];
    return [...items, ...(await this.stock.catalog(actor))];
  }
  async request(actor: ActorContext, key: string, raw: unknown) {
    const input = command.parse(raw);
    if (input.report_code === REPORT_CODE) {
      if (!this.reconciliation)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Laporan tidak tersedia');
      return this.reconciliation.request(actor, key, input);
    }
    return input.report_code === STOCK_REPORT
      ? this.stock.request(actor, key, input)
      : this.migration.report(actor, key, input);
  }
  async read(actor: ActorContext, id: string) {
    if (this.reconciliation && (await this.reconciliation.ownsJob(actor, id)))
      return this.reconciliation.read(actor, id);
    return (await this.stock.ownsJob(actor, id))
      ? this.stock.read(actor, id)
      : this.migration.readReport(actor, id);
  }
  async instruction(actor: ActorContext, id: string) {
    if (this.reconciliation && (await this.reconciliation.ownsAttachment(actor, id)))
      return this.reconciliation.downloadInstruction(actor, id);
    return (await this.stock.ownsAttachment(actor, id))
      ? this.stock.downloadInstruction(actor, id)
      : this.migration.downloadInstruction(actor, id);
  }
  async download(actor: ActorContext, id: string, until: number, signature: string) {
    if (this.reconciliation && (await this.reconciliation.ownsAttachment(actor, id)))
      return this.reconciliation.download(actor, id, until, signature);
    return (await this.stock.ownsAttachment(actor, id))
      ? this.stock.download(actor, id, until, signature)
      : this.migration.download(actor, id, until, signature);
  }
}
