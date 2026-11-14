import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { EmployeeController } from './employee.controller.js';
import { EmployeeService } from './employee.service.js';
@Module({
  imports: [IdentityAccessModule, ControlPlaneModule],
  controllers: [EmployeeController],
  providers: [EmployeeService],
})
export class EmployeesModule {}
