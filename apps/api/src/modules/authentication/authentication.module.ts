import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { HostnameResolutionModule } from '../hostname-resolution/hostname-resolution.module.js';
import { AuthRateLimiter } from './auth-rate-limiter.service.js';
import { AuthTransportService } from './auth-transport.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordChangeService } from './password-change.service.js';
import { mailerFromConfig, PASSWORD_RESET_MAILER } from './password-reset-mailer.js';
import { PasswordResetService } from './password-reset.service.js';
import type { ApiConfig } from '@tbpsr/config';
import { SERVER_CONFIG } from '../../infrastructure/tokens.js';

@Module({
  imports: [ControlPlaneModule, HostnameResolutionModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    MfaService,
    AuthRateLimiter,
    AuthTransportService,
    PasswordChangeService,
    PasswordResetService,
    {
      provide: PASSWORD_RESET_MAILER,
      useFactory: (config: ApiConfig) => mailerFromConfig(config),
      inject: [SERVER_CONFIG],
    },
  ],
  exports: [AuthService, MfaService, AuthRateLimiter, AuthTransportService],
})
export class AuthenticationModule {}
