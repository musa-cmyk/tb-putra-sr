import { Module } from '@nestjs/common';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { SalesReadService } from './sales-read.service.js';
import { SalesReadController } from './sales-read.controller.js';
@Module({
  imports: [IdentityAccessModule],
  controllers: [SalesReadController],
  providers: [SalesReadService],
  exports: [SalesReadService],
})
export class SalesModule {}
