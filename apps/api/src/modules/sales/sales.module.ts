import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { SalesOrderApprovalService } from './sales-order-approval.service.js';
import { SalesOrderApprovalAdapter } from './sales-order-approval.adapter.js';
import { SalesOrderApprovalController } from './sales-order-approval.controller.js';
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
import type { Database } from '@tbpsr/database';
import { DATABASE } from '../../infrastructure/tokens.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
import { PricingResolverService } from '../pricing/pricing-resolver.service.js';
import { SalesManualLimitService } from './sales-manual-limit.service.js';
import { SalesManualPriceService } from './sales-manual-price.service.js';
import { SalesManualLimitApprovalAdapter } from './sales-manual-limit-approval.adapter.js';
import { SalesManualPriceApprovalAdapter } from './sales-manual-price-approval.adapter.js';
import { SalesManualWorkspaceService } from './sales-manual-workspace.service.js';
import { SalesManualController, SalesManualLimitController } from './sales-manual.controller.js';
import { SalesManualLimitReadService } from './sales-manual-limit-read.service.js';
import { SalesManualLimitReadController } from './sales-manual-limit-read.controller.js';
import { SalesFileService } from './sales-file.service.js';
import { SalesFileController } from './sales-file.controller.js';
import { SalesFilesRuntime } from './sales-files.runtime.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { ApprovalReadService } from '../approvals/approval-read.service.js';
import { SalesConfirmService } from './sales-confirm.service.js';
import { SalesConfirmController } from './sales-confirm.controller.js';
import { SalesManualConfirmAdapter } from './sales-manual-confirm.adapter.js';
import { SalesReservationPolicyService } from './sales-reservation-policy.service.js';
import { SalesReservationPolicyApprovalAdapter } from './sales-reservation-policy-approval.adapter.js';
import { SalesReservationPolicyController } from './sales-reservation-policy.controller.js';
import { SalesStockReservationService } from './sales-stock-reservation.service.js';
import { SalesCancelService } from './sales-cancel.service.js';
import { SalesCancelController } from './sales-cancel.controller.js';
import { SalesCustomerOptionsController } from './sales-customer-options.controller.js';
import { SalesCustomerOptionsService } from './sales-customer-options.service.js';
import { SalesPostController } from './sales-post.controller.js';
import { SalesReceiptPrintController } from './sales-receipt-print.controller.js';
import { SalesReceiptPrintService } from './sales-receipt-print.service.js';
import { SalesRuntimeActivationController } from './sales-runtime-activation.controller.js';
import { SalesRuntimeActivationService } from './sales-runtime-activation.service.js';
import { SalesRuntimeActivationAdapter } from './sales-runtime-activation.adapter.js';
import { SalesRuntimeGuard } from './sales-runtime.guard.js';
import { SalesPostService } from './sales-post.service.js';
import { SalesVoidService } from './sales-void.service.js';
import { SalesVoidAdapter } from './sales-void.adapter.js';
import { SalesVoidController } from './sales-void.controller.js';
import { SalesCreditService } from './sales-credit.service.js';
import { SalesCreditOverrideAdapter } from './sales-credit.adapter.js';
import { SalesCreditController } from './sales-credit.controller.js';
import { InventoryModule } from '../inventory/inventory.module.js';
@Module({
  imports: [
    IdentityAccessModule,
    PricingModule,
    ControlPlaneModule,
    ApprovalsModule,
    InventoryModule,
  ],
  controllers: [
    SalesOrderApprovalController,
    SalesCustomerOptionsController,
    SalesCancelController,
    SalesReservationPolicyController,
    SalesConfirmController,
    SalesPostController,
    SalesReceiptPrintController,
    SalesVoidController,
    SalesCreditController,
    SalesRuntimeActivationController,
    SalesReadController,
    SalesDraftController,
    SalesPosLookupController,
    SalesManualController,
    SalesManualLimitController,
    SalesManualLimitReadController,
    SalesFileController,
  ],
  providers: [
    {
      provide: SalesOrderApprovalService,
      inject: [SalesManualPriceService, ApprovalRequestService, SalesStockReservationService],
      useFactory: (
        manual: SalesManualPriceService,
        requests: ApprovalRequestService,
        reservations: SalesStockReservationService,
      ) => new SalesOrderApprovalService(manual, requests, reservations),
    },
    {
      provide: SalesOrderApprovalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesOrderApprovalService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesOrderApprovalService) =>
        new SalesOrderApprovalAdapter(registry, service),
    },
    SalesCustomerOptionsService,
    SalesCancelService,
    SalesStockReservationService,
    {
      provide: SalesReservationPolicyService,
      inject: [DATABASE, PricingResolverService, SalesDraftRuntime],
      useFactory: (db: Database, resolver: PricingResolverService, runtime: SalesDraftRuntime) =>
        new SalesReservationPolicyService(db, resolver.pricing, runtime),
    },
    {
      provide: SalesRuntimeActivationService,
      inject: [DATABASE, PricingResolverService],
      useFactory: (db: Database, resolver: PricingResolverService) =>
        new SalesRuntimeActivationService(db, resolver.pricing),
    },
    {
      provide: SalesRuntimeActivationAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesRuntimeActivationService],
      useFactory: (
        registry: ApprovalSubjectAdapterRegistry,
        service: SalesRuntimeActivationService,
      ) => new SalesRuntimeActivationAdapter(registry, service),
    },
    {
      provide: SalesReservationPolicyApprovalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesReservationPolicyService],
      useFactory: (
        registry: ApprovalSubjectAdapterRegistry,
        service: SalesReservationPolicyService,
      ) => new SalesReservationPolicyApprovalAdapter(registry, service),
    },
    SalesConfirmService,
    SalesPostService,
    SalesReceiptPrintService,
    SalesCreditService,
    {
      provide: SalesCreditOverrideAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesCreditService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesCreditService) =>
        new SalesCreditOverrideAdapter(registry, service),
    },
    SalesVoidService,
    {
      provide: SalesVoidAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesVoidService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesVoidService) =>
        new SalesVoidAdapter(registry, service),
    },
    SalesRuntimeGuard,
    SalesManualConfirmAdapter,
    SalesReadService,
    SalesDraftRuntime,
    SalesDraftWriteService,
    DocumentNumberService,
    SalesPosLookupService,
    { provide: SalesFilesRuntime, useFactory: () => new SalesFilesRuntime() },
    {
      provide: SalesFileService,
      inject: [
        DATABASE,
        AccessPolicyService,
        AuditService,
        OutboxService,
        IdempotencyService,
        ApprovalReadService,
        SalesDraftRuntime,
        SalesFilesRuntime,
      ],
      useFactory: (
        db: Database,
        access: AccessPolicyService,
        audit: AuditService,
        outbox: OutboxService,
        idempotency: IdempotencyService,
        approvals: ApprovalReadService,
        runtime: SalesDraftRuntime,
        files: SalesFilesRuntime,
      ) => new SalesFileService(db, access, audit, outbox, idempotency, approvals, runtime, files),
    },
    {
      provide: SalesManualLimitService,
      inject: [DATABASE, PricingResolverService, SalesDraftRuntime],
      useFactory: (db: Database, resolver: PricingResolverService, runtime: SalesDraftRuntime) =>
        new SalesManualLimitService(db, resolver.pricing, runtime),
    },
    {
      provide: SalesManualPriceService,
      inject: [
        DATABASE,
        PricingResolverService,
        SalesManualLimitService,
        SalesDraftRuntime,
        SalesFileService,
      ],
      useFactory: (
        db: Database,
        resolver: PricingResolverService,
        limits: SalesManualLimitService,
        runtime: SalesDraftRuntime,
        files: SalesFileService,
      ) => new SalesManualPriceService(db, resolver, limits, runtime, files),
    },
    {
      provide: SalesManualWorkspaceService,
      inject: [SalesManualPriceService, SalesFileService],
      useFactory: (service: SalesManualPriceService, files: SalesFileService) =>
        new SalesManualWorkspaceService(service, files),
    },
    {
      provide: SalesManualLimitReadService,
      inject: [SalesManualLimitService],
      useFactory: (limits: SalesManualLimitService) => new SalesManualLimitReadService(limits),
    },
    {
      provide: SalesManualLimitApprovalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesManualLimitService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesManualLimitService) =>
        new SalesManualLimitApprovalAdapter(registry, service),
    },
    {
      provide: SalesManualPriceApprovalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, SalesManualPriceService],
      useFactory: (registry: ApprovalSubjectAdapterRegistry, service: SalesManualPriceService) =>
        new SalesManualPriceApprovalAdapter(registry, service),
    },
  ],
  exports: [SalesReadService, SalesDraftWriteService, SalesDraftRuntime, SalesRuntimeGuard],
})
export class SalesModule {}
