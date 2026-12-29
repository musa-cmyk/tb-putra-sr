import { Controller, Get, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { success, type AuthenticatedRequest } from '../../common/contracts.js';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { InventoryReadService } from './inventory-read.service.js';

const uuid = z.string().uuid();
const queryBoolean = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');
const page = {
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).optional(),
};
const balanceQuery = z
  .object({
    ...page,
    q: z.string().trim().min(1).max(160).optional(),
    branch_id: uuid.optional(),
    warehouse_id: uuid.optional(),
    location_id: uuid.optional(),
    sku_id: uuid.optional(),
    include_zero: queryBoolean.default(false),
    anomaly_only: queryBoolean.default(false),
  })
  .strict();
const minimumQuery = z
  .object({
    ...page,
    q: z.string().trim().min(1).max(160).optional(),
    status: z.enum(['BELOW', 'SET', 'UNSET']).optional(),
  })
  .strict();
const ledgerQuery = z
  .object({
    ...page,
    q: z.string().trim().min(1).max(160).optional(),
    warehouse_id: uuid.optional(),
    location_id: uuid.optional(),
    sku_id: uuid.optional(),
    movement_type: z
      .enum([
        'OPENING_BALANCE',
        'ADJUSTMENT_IN',
        'ADJUSTMENT_OUT',
        'OPNAME_VARIANCE',
        'TRANSFER_OUT',
        'TRANSFER_IN',
        'PURCHASE_RECEIPT',
        'PURCHASE_RETURN',
        'SALE_ISSUE',
        'SALES_RETURN_SELLABLE',
        'SALES_RETURN_DAMAGED',
        'WRITE_OFF',
        'REVERSAL',
      ])
      .optional(),
    reference_type: z.string().trim().min(1).max(48).optional(),
    reference_id: uuid.optional(),
    correlation_id: z.string().trim().min(1).max(96).optional(),
    occurred_at_gte: z.string().datetime({ offset: true }).optional(),
    occurred_at_lte: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.occurred_at_gte &&
      value.occurred_at_lte &&
      value.occurred_at_gte > value.occurred_at_lte
    )
      context.addIssue({
        code: 'custom',
        path: ['occurred_at_lte'],
        message: 'occurred_at_lte must not precede occurred_at_gte',
      });
  });
const reconciliationQuery = z
  .object({
    ...page,
    source_type: z.enum(['TRANSFER', 'ADJUSTMENT', 'OPNAME']).optional(),
    source_id: uuid.optional(),
    reconciliation_status: z.enum(['PENDING', 'RECONCILED', 'MISMATCH']).optional(),
  })
  .strict();
const reservationQuery = z
  .object({
    ...page,
    q: z.string().trim().min(1).max(160).optional(),
    branch_id: uuid.optional(),
    warehouse_id: uuid.optional(),
    location_id: uuid.optional(),
    sku_id: uuid.optional(),
    transfer_id: uuid.optional(),
    status: z
      .enum(['ACTIVE', 'PARTIAL', 'CONSUMED', 'RELEASED', 'CANCELLED', 'EXPIRED'])
      .optional(),
  })
  .strict();

@Controller()
@RequireCompanyContext({ allowBranchScope: true })
export class InventoryReadController {
  constructor(private readonly service: InventoryReadService) {}

  @Get('stock-reservations')
  @RequirePermission('inventory.reservation.read')
  async reservations(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = reservationQuery.parse(query);
    const result = await this.service.reservations(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.q ? { q: input.q } : {}),
      ...(input.branch_id ? { branchId: input.branch_id } : {}),
      ...(input.warehouse_id ? { warehouseId: input.warehouse_id } : {}),
      ...(input.location_id ? { locationId: input.location_id } : {}),
      ...(input.sku_id ? { skuId: input.sku_id } : {}),
      ...(input.transfer_id ? { transferId: input.transfer_id } : {}),
      ...(input.status ? { status: input.status } : {}),
    });
    return success(request, result.items, this.meta(result));
  }

  @Get('stock-balances')
  @RequirePermission('inventory.balance.read')
  async balances(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = balanceQuery.parse(query);
    const result = await this.service.balances(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.q ? { q: input.q } : {}),
      ...(input.branch_id ? { branchId: input.branch_id } : {}),
      ...(input.warehouse_id ? { warehouseId: input.warehouse_id } : {}),
      ...(input.location_id ? { locationId: input.location_id } : {}),
      ...(input.sku_id ? { skuId: input.sku_id } : {}),
      includeZero: input.include_zero,
      anomalyOnly: input.anomaly_only,
    });
    return success(request, result.items, this.meta(result));
  }

  @Get('inventory-ledger')
  @RequirePermission('inventory.ledger.read')
  async ledger(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = ledgerQuery.parse(query);
    const result = await this.service.ledger(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.q ? { q: input.q } : {}),
      ...(input.warehouse_id ? { warehouseId: input.warehouse_id } : {}),
      ...(input.location_id ? { locationId: input.location_id } : {}),
      ...(input.sku_id ? { skuId: input.sku_id } : {}),
      ...(input.movement_type ? { movementType: input.movement_type } : {}),
      ...(input.reference_type ? { referenceType: input.reference_type } : {}),
      ...(input.reference_id ? { referenceId: input.reference_id } : {}),
      ...(input.correlation_id ? { correlationId: input.correlation_id } : {}),
      ...(input.occurred_at_gte ? { occurredFrom: input.occurred_at_gte } : {}),
      ...(input.occurred_at_lte ? { occurredTo: input.occurred_at_lte } : {}),
    });
    return success(request, result.items, this.meta(result));
  }

  // DASH-01: SKUs below their minimum stock in the warehouses the user may see.
  @Get('low-stock')
  @RequirePermission('inventory.balance.read')
  async lowStock(@Req() request: AuthenticatedRequest) {
    const result = await this.service.lowStock(request.actor);
    return success(
      request,
      { total: result.total, items: result.items },
      {
        data_as_of: result.dataAsOf,
      },
    );
  }

  // STOK-MIN-01: the list where minimums are filled in (saved through PATCH /master/skus/{id}).
  @Get('stock-minimums')
  @RequirePermission('inventory.balance.read')
  async minimums(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = minimumQuery.parse(query);
    const result = await this.service.minimums(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.q ? { q: input.q } : {}),
      ...(input.status ? { status: input.status } : {}),
    });
    return success(request, result.items, this.meta(result));
  }

  @Get('inventory-summary')
  @RequirePermission('inventory.balance.read')
  async summary(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = balanceQuery.parse(query);
    const result = await this.service.summary(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.q ? { q: input.q } : {}),
      ...(input.warehouse_id ? { warehouseId: input.warehouse_id } : {}),
      ...(input.sku_id ? { skuId: input.sku_id } : {}),
      includeZero: input.include_zero,
      anomalyOnly: input.anomaly_only,
    });
    return success(request, result.items, this.meta(result));
  }

  @Get('inventory-reconciliation')
  @RequirePermission('inventory.ledger.read')
  async reconciliation(@Req() request: AuthenticatedRequest, @Query() query: unknown) {
    const input = reconciliationQuery.parse(query);
    const result = await this.service.reconciliation(request.actor, {
      pageSize: input.page_size,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.source_type ? { sourceType: input.source_type } : {}),
      ...(input.source_id ? { sourceId: input.source_id } : {}),
      ...(input.reconciliation_status ? { reconciliationStatus: input.reconciliation_status } : {}),
    });
    return success(request, result.items, this.meta(result));
  }

  private meta(result: { items: unknown[]; next: string | null; dataAsOf: string }) {
    return {
      page_size: result.items.length,
      next_cursor: result.next,
      data_as_of: result.dataAsOf,
      freshness_status: 'CURRENT' as const,
    };
  }
}
