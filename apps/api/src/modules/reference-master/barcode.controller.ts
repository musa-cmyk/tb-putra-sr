import { Body, Controller, Get, Headers, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { BarcodeService } from './barcode.service.js';

const uuid = z.string().uuid();
export const barcodeAssignmentSchema = z
  .object({
    barcode: z.string().trim().min(1).max(64),
    expected_version: z.number().int().positive().optional(),
  })
  .strict();

function etag(reply: FastifyReply, version: number): void {
  reply.header('ETag', `"v${version}"`);
}

@Controller('master/skus')
@RequireCompanyContext()
export class SkuBarcodeController {
  constructor(private readonly service: BarcodeService) {}

  @Post(':id/barcode')
  @RequirePermission('master.sku.update')
  async assign(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = barcodeAssignmentSchema.parse(body);
    const result = await this.service.assignSku(
      request.actor,
      key,
      uuid.parse(id),
      input.barcode,
      parseExpectedVersion(request, input.expected_version),
    );
    etag(reply, result.target_version_no);
    return success(request, result);
  }
}

@Controller('master/sku-units')
@RequireCompanyContext()
export class SkuUnitBarcodeController {
  constructor(private readonly service: BarcodeService) {}

  @Post(':id/barcode')
  @RequirePermission('master.sku_unit.update')
  async assign(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = barcodeAssignmentSchema.parse(body);
    const result = await this.service.assignSkuUnit(
      request.actor,
      key,
      uuid.parse(id),
      input.barcode,
      parseExpectedVersion(request, input.expected_version),
    );
    etag(reply, result.target_version_no);
    return success(request, result);
  }
}

@Controller('master/barcodes')
@RequireCompanyContext()
export class BarcodeLookupController {
  constructor(private readonly service: BarcodeService) {}

  @Get(':barcode')
  @RequirePermission('master.sku.read')
  lookup(@Req() request: AuthenticatedRequest, @Param('barcode') barcode: string) {
    return this.service
      .lookup(request.actor.companyId, barcode)
      .then((result) => success(request, result));
  }
}
