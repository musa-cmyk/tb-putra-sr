import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { SalesReportController } from './sales-report.controller.js';
import { SalesSummaryService } from './sales-summary.service.js';

// RPT-SALES-01: sales summary (read only).
@Module({
  imports: [IdentityAccessModule],
  providers: [SalesSummaryService],
  controllers: [SalesReportController],
})
export class SalesReportModule {}
