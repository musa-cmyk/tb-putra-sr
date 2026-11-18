import { Module } from '@nestjs/common';
import { AuthenticationModule } from '../authentication/authentication.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { AccessPolicyService } from './access-policy.service.js';
import { AuthenticationGuard, AuthorizationGuard } from './auth.guard.js';
import { IamAdministrationService } from './iam-administration.service.js';
import { IamController } from './iam.controller.js';
import {
  ApprovalPoliciesController,
  RolesController,
  UsersController,
} from './master-admin.controller.js';
import { MasterAdminService } from './master-admin.service.js';
import { UserPasswordService } from './user-password.service.js';

@Module({
  imports: [AuthenticationModule, ControlPlaneModule],
  controllers: [IamController, UsersController, RolesController, ApprovalPoliciesController],
  providers: [
    AccessPolicyService,
    AuthenticationGuard,
    AuthorizationGuard,
    IamAdministrationService,
    MasterAdminService,
    UserPasswordService,
  ],
  exports: [AccessPolicyService, AuthenticationGuard, AuthorizationGuard],
})
export class IdentityAccessModule {}
