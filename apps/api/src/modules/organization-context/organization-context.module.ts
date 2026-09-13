import { Module } from '@nestjs/common';
import { AuthenticationModule } from '../authentication/authentication.module.js';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ContextService } from './context.service.js';
import { MeController } from './me.controller.js';

@Module({
  imports: [AuthenticationModule, IdentityAccessModule, ControlPlaneModule],
  controllers: [MeController],
  providers: [ContextService],
  exports: [ContextService],
})
export class OrganizationContextModule {}
