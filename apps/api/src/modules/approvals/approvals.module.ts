import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ApprovalActionController } from './approval-action.controller.js';
import { ApprovalActionService } from './approval-action.service.js';
import { ApprovalReadController } from './approval-read.controller.js';
import { ApprovalReadService } from './approval-read.service.js';
import { ApprovalRequestService } from './approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from './approval-subject-adapter.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  controllers: [ApprovalReadController, ApprovalActionController],
  providers: [
    ApprovalSubjectAdapterRegistry,
    ApprovalRequestService,
    ApprovalReadService,
    ApprovalActionService,
  ],
  exports: [
    ApprovalSubjectAdapterRegistry,
    ApprovalRequestService,
    ApprovalReadService,
    ApprovalActionService,
  ],
})
export class ApprovalsModule {}
