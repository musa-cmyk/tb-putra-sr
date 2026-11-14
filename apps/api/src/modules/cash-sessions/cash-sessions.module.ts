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

// Nonactive source: deliberately not imported by AppModule; no runtime activation.
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  controllers: [CashSessionReadController, CashSessionOpenController],
  providers: [
    CashSessionReadService,
    CashSessionOpenService,
    DocumentNumberService,
    CashCountCaptureService,
    CashPaymentSourceService,
  ],
})
export class CashSessionsModule {}
