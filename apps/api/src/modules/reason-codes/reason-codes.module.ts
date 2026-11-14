import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ReasonCodeController } from './reason-code.controller.js';
import { ReasonCodeService } from './reason-code.service.js';
import { ReasonCodeWriterService } from './reason-code-writer.service.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { ApprovalsModule } from '../approvals/approvals.module.js';
import { ReasonCodeApprovalAdapter } from './reason-code-approval.adapter.js';
import { ReasonCodeProposalService } from './reason-code-proposal.service.js';
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule, ApprovalsModule],
  controllers: [ReasonCodeController],
  providers: [
    ReasonCodeService,
    ReasonCodeWriterService,
    ReasonCodeApprovalAdapter,
    ReasonCodeProposalService,
  ],
})
export class ReasonCodesModule {}
