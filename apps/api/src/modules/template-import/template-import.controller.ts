import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { TemplateImportService } from './template-import.service.js';

// IMP-01 (MIG-API-013): the CSV template the store fills in (Excel: Save As "CSV UTF-8").
@Controller('migration-templates')
@RequireCompanyContext()
export class TemplateImportController {
  constructor(private readonly service: TemplateImportService) {}
  @Get(':importType')
  @RequirePermission('migration.read')
  async template(
    @Req() request: AuthenticatedRequest,
    @Param('importType') importType: string,
    @Res() reply: FastifyReply,
  ) {
    await this.service.canRead(request.actor);
    const file = this.service.templateFile(
      z
        .enum([
          'CUSTOMER',
          'PRODUCT',
          'OPENING_STOCK',
          'OPENING_DEPOSIT',
          'OPENING_RECEIVABLE',
          'SUPPLIER',
          'OPENING_PAYABLE',
        ])
        .parse(importType),
    );
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
      .type('text/csv; charset=utf-8')
      .send(file.content);
  }
}
