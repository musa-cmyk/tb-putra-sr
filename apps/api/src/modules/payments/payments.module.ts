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
import { CashPaymentPostController } from './cash-payment-post.controller.js';
// Deliberately not imported by AppModule. No activation or live provider configuration.
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  providers: [
    BankReferenceReadService,
    CashReceiptListService,
    CashPaymentPostService,
    CashPaymentDraftService,
    DocumentNumberService,
  ],
  controllers: [
    BankReferenceReadController,
    CashReceiptListController,
    CashPaymentPostController,
    CashPaymentDraftController,
  ],
})
export class PaymentsModule {}
