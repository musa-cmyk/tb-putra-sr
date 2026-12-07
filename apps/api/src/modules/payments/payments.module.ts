import { CashReceiptListController } from './cash-receipt-list.controller.js';
import { BankReferenceReadController } from './bank-reference-read.controller.js';
import { BankReferenceReadService } from './bank-reference-read.service.js';
import { CashReceiptListService } from './cash-receipt-list.service.js';
import { CashPaymentDraftController } from './cash-payment-draft.controller.js';
import { CashPaymentDraftService } from './cash-payment-draft.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { CashPaymentPostService } from './cash-payment-post.service.js';
import { NonCashPaymentService } from './noncash-payment.service.js';
import { CashPaymentPostController } from './cash-payment-post.controller.js';
import { SalesModule } from '../sales/sales.module.js';
import { PaymentReceiptCancelController } from './payment-receipt-cancel.controller.js';
import { PaymentReceiptCancelService } from './payment-receipt-cancel.service.js';
import { CustomerDepositController } from './customer-deposit.controller.js';
import { CustomerDepositService } from './customer-deposit.service.js';
import { CustomerDepositWithdrawalService } from './customer-deposit-withdrawal.service.js';
import { CustomerDepositWithdrawalAdapter } from './customer-deposit-withdrawal.adapter.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ApprovalSubjectAdapterRegistry } from '../approvals/approval-subject-adapter.js';
// SIP-06a: registered in AppModule; cash writers run only behind SalesRuntimeGuard (approved sales
// activation or verified DEMO). Each counter still needs an approved cash context (CMD-04).
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, SalesModule, ApprovalsModule],
  providers: [
    BankReferenceReadService,
    CashReceiptListService,
    CashPaymentPostService,
    CustomerDepositService,
    CustomerDepositWithdrawalService,
    {
      provide: CustomerDepositWithdrawalAdapter,
      inject: [ApprovalSubjectAdapterRegistry, CustomerDepositWithdrawalService],
      useFactory: (
        registry: ApprovalSubjectAdapterRegistry,
        service: CustomerDepositWithdrawalService,
      ) => new CustomerDepositWithdrawalAdapter(registry, service),
    },
    CashPaymentDraftService,
    NonCashPaymentService,
    PaymentReceiptCancelService,
    DocumentNumberService,
  ],
  controllers: [
    BankReferenceReadController,
    CashReceiptListController,
    CashPaymentPostController,
    CashPaymentDraftController,
    PaymentReceiptCancelController,
    CustomerDepositController,
  ],
})
export class PaymentsModule {}
