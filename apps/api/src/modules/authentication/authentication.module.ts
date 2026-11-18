import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { HostnameResolutionModule } from '../hostname-resolution/hostname-resolution.module.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { AuthTransportService } from './auth-transport.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordChangeService } from './password-change.service.js';

@Module({
  imports: [ControlPlaneModule, HostnameResolutionModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    MfaService,
    AuthRateLimiter,
    AuthTransportService,
    PasswordChangeService,
  ],
  exports: [AuthService, MfaService, AuthRateLimiter, AuthTransportService],
})
export class AuthenticationModule {}
