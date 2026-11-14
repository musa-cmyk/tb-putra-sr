import { PaymentMethodReadService } from './payment-method-read.service.js';
import { PaymentMethodNameService } from './payment-method-name.service.js';
import { PaymentMethodNameController } from './payment-method-name.controller.js';
import { PaymentMethodNameApprovalAdapter } from './payment-method-name-approval.adapter.js';
import { PaymentMethodNameProposalService } from './payment-method-name-proposal.service.js';
import { PaymentMethodNameProposalController } from './payment-method-name-proposal.controller.js';
import { PaymentMethodReadController } from './payment-method-read.controller.js';
import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import {
  CashContextConfigurationAdapter,
  ReceiptSequenceConfigurationAdapter,
} from './payment-configuration.adapter.js';
import { PaymentConfigurationProposalService } from './payment-configuration-proposal.service.js';
import { PaymentConfigurationController } from './payment-configuration.controller.js';
// SIP-06a: registered in AppModule. Every change stays an F0-B proposal for an independent checker.
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, ApprovalsModule],
  providers: [
    PaymentMethodNameApprovalAdapter,
    PaymentMethodNameProposalService,
    PaymentMethodNameService,
    PaymentMethodReadService,
    CashContextConfigurationAdapter,
    ReceiptSequenceConfigurationAdapter,
    PaymentConfigurationProposalService,
  ],
  controllers: [
    PaymentMethodNameProposalController,
    PaymentMethodNameController,
    PaymentMethodReadController,
    PaymentConfigurationController,
  ],
})
export class PaymentConfigurationModule {}
