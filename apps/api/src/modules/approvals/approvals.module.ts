import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ApprovalRequestService } from './approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from './approval-subject-adapter.js';

@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  providers: [ApprovalSubjectAdapterRegistry, ApprovalRequestService],
  exports: [ApprovalSubjectAdapterRegistry, ApprovalRequestService],
})
export class ApprovalsModule {}
