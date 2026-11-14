import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { CashSessionOpenController } from './cash-session-open.controller.js';
import { CashSessionOpenService } from './cash-session-open.service.js';
import { CashSessionReadController } from './cash-session-read.controller.js';
import { CashSessionReadService } from './cash-session-read.service.js';
import { CashCountCaptureService } from './cash-count-capture.service.js';
import { CashPaymentSourceService } from './cash-payment-source.service.js';
import { SalesModule } from '../sales/sales.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { CashSessionCloseController } from './cash-session-close.controller.js';
import { CashSessionCloseService } from './cash-session-close.service.js';
import { CashSessionClosingAdapter } from './cash-session-closing.adapter.js';

// SIP-06a: registered in AppModule; session writers run only behind SalesRuntimeGuard.
// CMD-13 closing follows CSH-CLOSE-01..04; nonzero variance needs an independent checker.
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, SalesModule, ApprovalsModule],
  controllers: [CashSessionCloseController, CashSessionReadController, CashSessionOpenController],
  providers: [
    CashSessionReadService,
    CashSessionOpenService,
    DocumentNumberService,
    CashCountCaptureService,
    CashPaymentSourceService,
    CashSessionCloseService,
    CashSessionClosingAdapter,
  ],
})
export class CashSessionsModule {}
