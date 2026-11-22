import { PaymentMethodReadService } from './payment-method-read.service.js';
import { PaymentMethodNameService } from './payment-method-name.service.js';
import { PaymentMethodNameController } from './payment-method-name.controller.js';
import { PaymentMethodNameApprovalAdapter } from './payment-method-name-approval.adapter.js';
import { PaymentMethodNameProposalService } from './payment-method-name-proposal.service.js';
import { PaymentMethodNameProposalController } from './payment-method-name-proposal.controller.js';
import { PaymentMethodReadController } from './payment-method-read.controller.js';
import { PaymentMethodCreateController } from './payment-method-create.controller.js';
import { PaymentMethodCreateService } from './payment-method-create.service.js';
import { BankCreateController } from './bank-create.controller.js';
import { BankCreateService } from './bank-create.service.js';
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
// SIP-06a: registered in AppModule. Configuration changes stay F0-B proposals for an independent
// checker; creating a payment method (SETUP-02) or bank account (PAY-NC-01a) is a plain master create that moves no money until an
// approved counter context exists.
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, ApprovalsModule],
  providers: [
    PaymentMethodNameApprovalAdapter,
    PaymentMethodNameProposalService,
    PaymentMethodNameService,
    PaymentMethodReadService,
    PaymentMethodCreateService,
    BankCreateService,
    CashContextConfigurationAdapter,
    ReceiptSequenceConfigurationAdapter,
    PaymentConfigurationProposalService,
  ],
  controllers: [
    PaymentMethodNameProposalController,
    PaymentMethodNameController,
    PaymentMethodReadController,
    PaymentMethodCreateController,
    BankCreateController,
    PaymentConfigurationController,
  ],
})
export class PaymentConfigurationModule {}
