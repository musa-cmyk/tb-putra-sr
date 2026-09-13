import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { HostnameAdministrationService } from './hostname-administration.service.js';
import { HostnameController } from './hostname.controller.js';
import { HostnameResolutionService } from './hostname-resolution.service.js';

@Module({
  imports: [ControlPlaneModule],
  controllers: [HostnameController],
  providers: [HostnameResolutionService, HostnameAdministrationService],
  exports: [HostnameResolutionService],
})
export class HostnameResolutionModule {}
