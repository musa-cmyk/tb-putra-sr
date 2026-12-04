import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { InfrastructureModule } from './infrastructure/infrastructure.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { ApprovalsModule } from './modules/approvals/approvals.module.js';
import { AuthenticationModule } from './modules/authentication/authentication.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { HostnameResolutionModule } from './modules/hostname-resolution/hostname-resolution.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { AuthenticationGuard, AuthorizationGuard } from './modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from './modules/identity-access/identity-access.module.js';
import { OrganizationContextModule } from './modules/organization-context/organization-context.module.js';
import { ReferenceMasterModule } from './modules/reference-master/reference-master.module.js';
import { PurchasingModule } from './modules/purchasing/purchasing.module.js';
import { CustomerMasterModule } from './modules/customer-master/customer.module.js';
import { PricingModule } from './modules/pricing/pricing.module.js';
import { PublicCatalogModule } from './modules/public-catalog/public-catalog.module.js';
import { SalesModule } from './modules/sales/sales.module.js';
import { FilesReportingModule } from './modules/files-reporting/files-reporting.module.js';
import { MigrationDemoModule } from './modules/migration-demo/migration.module.js';
import { DeliveryModule } from './modules/delivery/delivery.module.js';
import { ReturnsModule } from './modules/returns/returns.module.js';
import { EmployeesModule } from './modules/employees/employees.module.js';
import { StockLocationsModule } from './modules/stock-locations/stock-locations.module.js';
import { ReasonCodesModule } from './modules/reason-codes/reason-codes.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { PaymentConfigurationModule } from './modules/payments/payment-configuration.module.js';
import { CustomerCreditModule } from './modules/customer-credit/customer-credit.module.js';
import { ReceivablesModule } from './modules/receivables/receivables.module.js';
import { CashSessionsModule } from './modules/cash-sessions/cash-sessions.module.js';
import { SalesReportModule } from './modules/sales-report/sales-report.module.js';

@Module({
  imports: [
    InfrastructureModule,
    AuthenticationModule,
    IdentityAccessModule,
    OrganizationContextModule,
    HostnameResolutionModule,
    ApprovalsModule,
    ReferenceMasterModule,
    InventoryModule,
    PurchasingModule,
    CustomerMasterModule,
    PricingModule,
    PublicCatalogModule,
    SalesModule,
    FilesReportingModule,
    MigrationDemoModule,
    DeliveryModule,
    ReturnsModule,
    EmployeesModule,
    StockLocationsModule,
    ReasonCodesModule,
    // SIP-06a (Owner 2026-11-14): payments follow the approved sales activation.
    PaymentConfigurationModule,
    CustomerCreditModule,
    ReceivablesModule,
    PaymentsModule,
    CashSessionsModule,
    SalesReportModule,
    AuditModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useExisting: AuthenticationGuard },
    { provide: APP_GUARD, useExisting: AuthorizationGuard },
  ],
})
export class AppModule {}
