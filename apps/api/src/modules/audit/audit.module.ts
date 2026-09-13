import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { AuditQueryController } from './audit-query.controller.js';

@Module({ imports: [ControlPlaneModule], controllers: [AuditQueryController] })
export class AuditModule {}
