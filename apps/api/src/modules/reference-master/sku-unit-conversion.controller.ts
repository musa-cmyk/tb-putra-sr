import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import {
  parseExpectedVersion,
  success,
  type AuthenticatedRequest,
} from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { SkuUnitConversionService } from './sku-unit-conversion.service.js';

const uuid = z.string().uuid();
const conversion = z
  .string()
  .trim()
  .regex(/^\d{1,11}(?:\.\d{1,8})?$/);
const timestamp = z.string().datetime({ offset: true });
const common = {
  conversion_to_base: conversion,
  allow_sales: z.boolean(),
  allow_purchase: z.boolean(),
  effective_from: timestamp,
  effective_to: timestamp.nullable().optional(),
  expected_version: z.number().int().positive().optional(),
  supersedes_approval_request_id: uuid.nullable().optional(),
};
export const createConversionProposalSchema = z.object({ unit_id: uuid, ...common }).strict();
export const supersedeConversionProposalSchema = z.object(common).strict();
export const deactivateConversionProposalSchema = z
  .object({
    effective_from: timestamp,
    expected_version: z.number().int().positive().optional(),
    supersedes_approval_request_id: uuid.nullable().optional(),
  })
  .strict();

@Controller('master/skus')
@RequireCompanyContext()
export class SkuUnitLineageController {
  constructor(private readonly service: SkuUnitConversionService) {}

  @Get(':skuId/units')
  @RequirePermission('master.sku_unit.read')
  async lineage(@Req() request: AuthenticatedRequest, @Param('skuId') skuId: string) {
    return success(request, await this.service.lineage(request.actor.companyId, uuid.parse(skuId)));
  }

  @Post(':skuId/units/requests')
  @RequirePermission('master.sku_unit.create')
  async proposeCreate(
    @Req() request: AuthenticatedRequest,
    @Param('skuId') skuId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = createConversionProposalSchema.parse(body);
    const result = await this.service.proposeCreate(request.actor, key, uuid.parse(skuId), {
      ...input,
      expected_version: parseExpectedVersion(request, input.expected_version),
    });
    return success(request, result);
  }
}

@Controller('master/sku-units')
@RequireCompanyContext()
export class SkuUnitRevisionController {
  constructor(private readonly service: SkuUnitConversionService) {}

  @Post(':skuUnitId/supersede-requests')
  @RequirePermission('master.sku_unit.update')
  async proposeSupersede(
    @Req() request: AuthenticatedRequest,
    @Param('skuUnitId') skuUnitId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = supersedeConversionProposalSchema.parse(body);
    const result = await this.service.proposeSupersede(request.actor, key, uuid.parse(skuUnitId), {
      ...input,
      expected_version: parseExpectedVersion(request, input.expected_version),
    });
    return success(request, result);
  }

  @Post(':skuUnitId/deactivate-requests')
  @RequirePermission('master.sku_unit.deactivate')
  async proposeDeactivate(
    @Req() request: AuthenticatedRequest,
    @Param('skuUnitId') skuUnitId: string,
    @Headers('idempotency-key') key: string,
    @Body() body: unknown,
  ) {
    const input = deactivateConversionProposalSchema.parse(body);
    const result = await this.service.proposeDeactivate(request.actor, key, uuid.parse(skuUnitId), {
      ...input,
      expected_version: parseExpectedVersion(request, input.expected_version),
    });
    return success(request, result);
  }
}
