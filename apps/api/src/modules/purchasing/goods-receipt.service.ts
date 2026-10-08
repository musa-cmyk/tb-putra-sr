import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import {
  InventoryPostingService,
  type InventoryPostingCommand,
} from '../inventory/inventory-posting.service.js';
import { DocumentNumberService } from './document-number.service.js';
import { PurchaseOrderService } from './purchase-order.service.js';
import {
  PurchasingKernel,
  conflict,
  current,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import {
  add,
  assertReversible,
  decimal,
  exactProduct,
  remainingReversible,
  scaled,
} from './purchasing-quantity.js';
import type { ReceiptInput, ReversalInput } from './purchasing.schemas.js';

export interface ReceiptRow extends PurchasingRecord {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  purchase_order_id: string | null;
  status: string;
  version_no: number;
  approval_request_id: string | null;
  inventory_posting_id: string | null;
  receipt_type: string;
}
export interface ReceiptLine extends PurchasingRecord {
  id: string;
  goods_receipt_id: string;
  purchase_order_item_id: string | null;
  sku_id: string;
  sku_unit_id: string;
  stock_location_id: string;
  accepted_qty_base: string;
  rejected_qty_base: string;
  received_qty_base: string;
  unit_cost: string;
  batch_no: string | null;
  expiry_date: string | null;
  condition: string;
}
export interface ReversalRow extends PurchasingRecord {
  id: string;
  goods_receipt_id: string;
  status: string;
  version_no: number;
  approval_request_id: string | null;
  reason_code_id: string;
  reason: string;
}

@Injectable()
export class GoodsReceiptService {
  constructor(
    readonly kernel: PurchasingKernel,
    readonly orders: PurchaseOrderService,
    private readonly numbers: DocumentNumberService,
    private readonly requests: ApprovalRequestService,
    private readonly inventory: InventoryPostingService,
  ) {}
  async row(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<ReceiptRow> {
    const result =
      await sql<ReceiptRow>`SELECT * FROM goods_receipts WHERE company_id=${actor.companyId} AND id=${id} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Goods receipt not found');
    return result.rows[0];
  }
  async lines(trx: PurchasingTransaction, actor: ActorContext, id: string): Promise<ReceiptLine[]> {
    return (
      await sql<ReceiptLine>`SELECT * FROM goods_receipt_items WHERE company_id=${actor.companyId} AND goods_receipt_id=${id} ORDER BY line_no`.execute(
        trx,
      )
    ).rows;
  }
  async validateLocation(
    trx: PurchasingTransaction,
    actor: ActorContext,
    receipt: ReceiptRow,
    line: ReceiptLine,
  ): Promise<void> {
    const result = await sql<{
      location_type: string;
      branch_id: string | null;
      warehouse_id: string | null;
      sellable: boolean;
    }>`SELECT location_type,branch_id,warehouse_id,sellable FROM stock_locations WHERE company_id=${actor.companyId} AND id=${line.stock_location_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
      trx,
    );
    const row = result.rows[0];
    if (
      !row ||
      (line.condition === 'GOOD' &&
        (row.location_type !== 'WAREHOUSE' || row.warehouse_id !== receipt.warehouse_id)) ||
      (line.condition === 'DAMAGED' &&
        (!['QUARANTINE', 'DAMAGED'].includes(row.location_type) ||
          row.sellable ||
          (row.branch_id !== null && row.branch_id !== receipt.branch_id) ||
          (row.warehouse_id !== null && row.warehouse_id !== receipt.warehouse_id)))
    )
      conflict('Current receipt condition/location ownership differs from canonical lineage');
  }
  async validateQuantities(
    trx: PurchasingTransaction,
    actor: ActorContext,
    line: {
      sku_id: string;
      unit_id: string;
      received_qty: string;
      accepted_qty_base: string;
      rejected_qty_base: string;
    },
  ): Promise<void> {
    const rule = (
      await sql<{
        purchase_scale: number;
        base_scale: number;
      }>`SELECT u.decimal_scale AS purchase_scale,b.decimal_scale AS base_scale FROM product_skus s
      JOIN units u ON u.company_id=s.company_id AND u.id=${line.unit_id} JOIN units b ON b.company_id=s.company_id AND b.id=s.base_unit_id
      WHERE s.company_id=${actor.companyId} AND s.id=${line.sku_id} AND s.active AND s.purchase_enabled AND s.deleted_at IS NULL
        AND u.active AND u.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL FOR SHARE OF s,u,b`.execute(
        trx,
      )
    ).rows[0];
    if (!rule) conflict('Active receipt SKU and units are required');
    for (const [field, value, scale] of [
      ['received_qty', line.received_qty, rule.purchase_scale],
      ['accepted_qty_base', line.accepted_qty_base, rule.base_scale],
      ['rejected_qty_base', line.rejected_qty_base, rule.base_scale],
    ] as const) {
      if (scaled(value, 4) % 10n ** BigInt(4 - scale) !== 0n)
        throw AppError.validation(
          field,
          'DECIMAL_SCALE_EXCEEDED',
          'Quantity exceeds canonical unit precision',
        );
    }
  }
  async scope(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    permission: string,
  ): Promise<void> {
    const row = await this.row(trx, actor, id);
    await this.kernel.authorize(trx, actor, permission, row.branch_id, row.warehouse_id);
  }
  async detail(actor: ActorContext, id: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.scope(trx, actor, id, 'purchase.receipt.read');
      const row = await this.row(trx, actor, id);
      const lines = await this.lines(trx, actor, id);
      const remaining = [];
      for (const line of lines)
        remaining.push({
          ...line,
          remaining_reversible_qty: await this.remaining(trx, actor, line),
        });
      const accepted = lines.reduce((sum, line) => add(sum, line.accepted_qty_base), '0.0000');
      const reversed = await sql<{
        qty: string;
      }>`SELECT coalesce(sum(i.quantity_base),0)::text AS qty FROM goods_receipt_reversal_items i JOIN goods_receipt_reversals r ON r.company_id=i.company_id AND r.id=i.reversal_id WHERE r.company_id=${actor.companyId} AND r.goods_receipt_id=${id} AND r.status='POSTED'`.execute(
        trx,
      );
      const quantity = reversed.rows[0]!.qty;
      const discrepancy =
        await sql<PurchasingRecord>`SELECT * FROM goods_receipt_discrepancies WHERE company_id=${actor.companyId} AND goods_receipt_id=${id} ORDER BY created_at,id`.execute(
          trx,
        );
      const counters =
        await sql<PurchasingRecord>`SELECT c.id,c.document_no,c.status,c.reason,c.approval_request_id,c.inventory_posting_id,c.posted_at,r.status AS approval_status FROM goods_receipt_reversals c LEFT JOIN approval_requests r ON r.company_id=c.company_id AND r.id=c.approval_request_id WHERE c.company_id=${actor.companyId} AND c.goods_receipt_id=${id} ORDER BY c.created_at,c.id`.execute(
          trx,
        );
      const approval = row.approval_request_id
        ? await sql<{
            status: string;
          }>`SELECT status FROM approval_requests WHERE company_id=${actor.companyId} AND id=${row.approval_request_id}`.execute(
            trx,
          )
        : null;
      const policies =
        await sql<PurchasingRecord>`SELECT e.* FROM goods_receipt_policy_evidence e JOIN goods_receipt_items l ON l.company_id=e.company_id AND l.id=e.goods_receipt_item_id WHERE l.company_id=${actor.companyId} AND l.goods_receipt_id=${id} ORDER BY l.line_no`.execute(
          trx,
        );
      return json({
        ...row,
        approval_status: approval?.rows[0]?.status ?? null,
        lines: remaining,
        receipt_policy_evidence: policies.rows,
        discrepancies: discrepancy.rows,
        reversal_history: counters.rows,
        reversal_condition:
          scaled(quantity, 4) === 0n
            ? 'NONE'
            : scaled(quantity, 4) === scaled(accepted, 4)
              ? 'FULLY_REVERSED'
              : 'PARTIALLY_REVERSED',
      }) as PurchasingRecord;
    });
  }
  async snapshot(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    reversal = false,
  ): Promise<PurchasingRecord> {
    if (reversal) {
      const counter = await this.counter(trx, actor, id);
      const receipt = await this.row(trx, actor, counter.goods_receipt_id);
      const lines =
        await sql<PurchasingRecord>`SELECT i.id,i.goods_receipt_item_id,i.quantity_base::text,source.sku_id,source.unit_id,source.sku_unit_id,source.conversion_to_base::text,source.stock_location_id,source.batch_no,source.expiry_date,source.condition,source.accepted_qty_base::text,source.unit_cost::text
        FROM goods_receipt_reversal_items i JOIN goods_receipt_items source ON source.company_id=i.company_id AND source.id=i.goods_receipt_item_id WHERE i.company_id=${actor.companyId} AND i.reversal_id=${id} ORDER BY i.goods_receipt_item_id`.execute(
          trx,
        );
      return json({
        id,
        goods_receipt_id: receipt.id,
        original_inventory_posting_id: receipt.inventory_posting_id,
        warehouse_id: receipt.warehouse_id,
        reason_code_id: counter.reason_code_id,
        reason: counter.reason,
        lines: lines.rows,
      }) as PurchasingRecord;
    }
    const row = await this.row(trx, actor, id);
    const content = { ...row };
    for (const field of [
      'status',
      'version_no',
      'approval_request_id',
      'inventory_posting_id',
      'posted_at',
      'posted_by',
      'updated_at',
      'updated_by',
    ])
      delete content[field];
    return json({ ...content, lines: await this.lines(trx, actor, id) }) as PurchasingRecord;
  }
  async create(actor: ActorContext, key: string, input: ReceiptInput): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.receipt.create',
      key,
      'receipt.create',
      input,
      async (trx) => {
        const warehouse = await this.kernel.warehouse(trx, actor, input.warehouse_id);
        await this.kernel.authorize(
          trx,
          actor,
          'purchase.receipt.create',
          warehouse.branch_id,
          input.warehouse_id,
        );
        if (input.purchase_order_id)
          await this.orders.scope(trx, actor, input.purchase_order_id, 'purchase.receipt.create');
      },
      async (trx) => {
        const warehouse = await this.kernel.warehouse(trx, actor, input.warehouse_id);
        if (input.purchase_order_id) {
          const order = await this.orders.row(trx, actor, input.purchase_order_id, true);
          if (
            !['APPROVED', 'PARTIAL_RECEIVED'].includes(order.status) ||
            order.supplier_id !== input.supplier_id ||
            order.warehouse_id !== input.warehouse_id
          )
            conflict('PO receiving context is not eligible');
        } else {
          await this.kernel.authorize(
            trx,
            actor,
            'purchase.receipt.non_po',
            warehouse.branch_id,
            input.warehouse_id,
          );
          const config = await this.kernel.config(
            trx,
            actor,
            warehouse.branch_id,
            'NON_PO_ALLOWANCE',
          );
          if (
            !config ||
            typeof config !== 'object' ||
            Array.isArray(config) ||
            config.enabled !== true ||
            !Array.isArray(config.warehouse_ids) ||
            !config.warehouse_ids.includes(input.warehouse_id) ||
            typeof config.max_value !== 'string'
          )
            conflict('Non-PO branch/value allowance is not configured');
          const value = input.lines.reduce(
            (sum, line) =>
              add(sum, exactProduct(line.accepted_qty_base, 4, line.unit_cost, 6, 2), 2),
            '0.00',
          );
          if (scaled(value, 2) > scaled(config.max_value, 2))
            conflict('Non-PO receipt exceeds configured value allowance');
          if (!input.reason_code_id || !input.reference)
            conflict('Non-PO reason and reference are required');
        }
        const supplier =
          await sql`SELECT id FROM suppliers WHERE company_id=${actor.companyId} AND id=${input.supplier_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
        if (!supplier.rows.length) conflict('Active supplier is required');
        if (input.reason_code_id)
          await this.kernel.reason(trx, actor, input.reason_code_id, input.notes, input.reference);
        const id = randomUUID(),
          number = await this.numbers.allocate(
            trx,
            actor,
            warehouse.branch_id,
            'GOODS_RECEIPT',
            id,
          );
        await sql`INSERT INTO goods_receipts(id,company_id,branch_id,warehouse_id,supplier_id,purchase_order_id,document_no,receipt_type,received_at,received_by,supplier_document_no,reason_code_id,reference,notes,created_by)
      VALUES(${id},${actor.companyId},${warehouse.branch_id},${input.warehouse_id},${input.supplier_id},${input.purchase_order_id},${number},${input.purchase_order_id ? 'PO' : 'NON_PO'},${input.received_at},${actor.userId},${input.supplier_document_no},${input.reason_code_id},${input.reference},${input.notes},${actor.userId})`.execute(
          trx,
        );
        for (const [index, line] of input.lines.entries()) {
          const location = await sql<{
            location_type: string;
          }>`SELECT location_type FROM stock_locations WHERE company_id=${actor.companyId} AND id=${line.stock_location_id}
        AND (warehouse_id=${input.warehouse_id} OR (warehouse_id IS NULL AND (branch_id=${warehouse.branch_id} OR branch_id IS NULL))) AND active AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
          const type = location.rows[0]?.location_type;
          if (
            !type ||
            type === 'IN_TRANSIT' ||
            (line.condition === 'DAMAGED' && !['QUARANTINE', 'DAMAGED'].includes(type)) ||
            (line.condition === 'GOOD' && type !== 'WAREHOUSE')
          )
            conflict('Receipt condition/location lineage is invalid');
          let unit: { unit_id: string; conversion_to_base: string } | undefined;
          if (input.purchase_order_id) {
            const item = await sql<{
              unit_id: string;
              conversion_to_base: string;
            }>`SELECT unit_id,conversion_to_base::text FROM purchase_order_items WHERE company_id=${actor.companyId} AND id=${line.purchase_order_item_id} AND purchase_order_id=${input.purchase_order_id} AND sku_id=${line.sku_id} AND sku_unit_id=${line.sku_unit_id}`.execute(
              trx,
            );
            unit = item.rows[0];
          } else {
            if (line.purchase_order_item_id) conflict('Non-PO receipt cannot reference PO line');
            const result = await sql<{
              unit_id: string;
              conversion_to_base: string;
            }>`SELECT unit_id,conversion_to_base::text FROM sku_units WHERE company_id=${actor.companyId} AND id=${line.sku_unit_id} AND sku_id=${line.sku_id} AND allow_purchase AND active AND deleted_at IS NULL AND effective_from<=now() AND (effective_to IS NULL OR effective_to>now()) FOR SHARE`.execute(
              trx,
            );
            unit = result.rows[0];
          }
          if (!unit) conflict('Receipt SKU/unit/PO lineage is invalid');
          const received = decimal(line.received_qty, 4, true),
            base = exactProduct(received, 4, unit.conversion_to_base, 8, 4),
            accepted = decimal(line.accepted_qty_base, 4),
            rejected = decimal(line.rejected_qty_base, 4);
          await this.validateQuantities(trx, actor, {
            sku_id: line.sku_id,
            unit_id: unit.unit_id,
            received_qty: received,
            accepted_qty_base: accepted,
            rejected_qty_base: rejected,
          });
          if (add(accepted, rejected) !== base)
            conflict('Accepted plus rejected must equal physically received base quantity');
          if ((scaled(rejected, 4) > 0n || line.condition === 'DAMAGED') && !line.reason_code_id)
            conflict('Discrepancy reason is required');
          if (line.reason_code_id)
            await this.kernel.reason(
              trx,
              actor,
              line.reason_code_id,
              input.notes,
              line.evidence_reference,
            );
          const lineId = randomUUID();
          await sql`INSERT INTO goods_receipt_items(id,company_id,goods_receipt_id,line_no,purchase_order_item_id,sku_id,unit_id,sku_unit_id,conversion_to_base,received_qty,received_qty_base,accepted_qty_base,rejected_qty_base,stock_location_id,condition,unit_cost,batch_no,expiry_date,reason_code_id,evidence_reference)
        VALUES(${lineId},${actor.companyId},${id},${index + 1},${line.purchase_order_item_id},${line.sku_id},${unit.unit_id},${line.sku_unit_id},${unit.conversion_to_base},${received},${base},${accepted},${rejected},${line.stock_location_id},${line.condition},${decimal(line.unit_cost, 6)},${line.batch_no},${line.expiry_date},${line.reason_code_id},${line.evidence_reference})`.execute(
            trx,
          );
          if (line.reason_code_id) {
            for (const [category, quantity] of [
              ['DAMAGED', line.condition === 'DAMAGED' ? accepted : '0.0000'],
              ['REJECTED', rejected],
            ] as const) {
              if (scaled(quantity, 4) > 0n)
                await sql`INSERT INTO goods_receipt_discrepancies(id,company_id,goods_receipt_id,goods_receipt_item_id,category,quantity_base,reason_code_id,evidence_reference,created_by)
        VALUES(${randomUUID()},${actor.companyId},${id},${lineId},${category},${quantity},${line.reason_code_id},${line.evidence_reference},${actor.userId})`.execute(
                  trx,
                );
            }
          }
        }
        const result = json(await this.row(trx, actor, id)) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.goods_receipt',
          id,
          'purchase.receipt.created',
          result,
          warehouse.branch_id,
        );
        return result;
      },
    );
  }
  async lockReceiving(
    trx: PurchasingTransaction,
    actor: ActorContext,
    receipt: ReceiptRow,
  ): Promise<void> {
    // Every writer uses PO before original receipt; Inventory locks balances in sorted order.
    if (receipt.purchase_order_id) {
      const order = await this.orders.row(trx, actor, receipt.purchase_order_id, true);
      if (!['APPROVED', 'PARTIAL_RECEIVED', 'RECEIVED'].includes(order.status))
        conflict('PO is closed or ineligible for receipt correction');
    }
    await this.row(trx, actor, receipt.id, true);
    const frozen =
      await sql`SELECT id FROM stock_opnames WHERE company_id=${actor.companyId} AND warehouse_id=${receipt.warehouse_id} AND freeze_movement AND status IN ('DRAFT','COUNTING','REVIEW','PENDING_APPROVAL','APPROVED') LIMIT 1`.execute(
        trx,
      );
    if (frozen.rows.length) conflict('Receipt warehouse movement is frozen by stock opname');
  }
  async excess(
    trx: PurchasingTransaction,
    actor: ActorContext,
    receipt: ReceiptRow,
  ): Promise<boolean> {
    if (!receipt.purchase_order_id) return false;
    const result = await sql<{
      excess: boolean;
    }>`SELECT EXISTS(SELECT 1 FROM (SELECT purchase_order_item_id,sum(accepted_qty_base) AS accepted FROM goods_receipt_items WHERE company_id=${actor.companyId} AND goods_receipt_id=${receipt.id} GROUP BY purchase_order_item_id) incoming JOIN purchase_order_items p ON p.company_id=${actor.companyId} AND p.id=incoming.purchase_order_item_id WHERE incoming.accepted+p.received_qty_base_cache>p.qty_base) AS excess`.execute(
      trx,
    );
    return result.rows[0]!.excess;
  }
  async post(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.receipt.post',
      key,
      'receipt.post',
      { id, expected },
      (trx) => this.scope(trx, actor, id, 'purchase.receipt.post'),
      async (trx) => {
        const preliminary = await this.row(trx, actor, id);
        await this.lockReceiving(trx, actor, preliminary);
        const row = await this.row(trx, actor, id);
        current(row, expected);
        if (!['DRAFT', 'PENDING_APPROVAL'].includes(row.status))
          conflict('Receipt cannot be posted');
        const currentWarehouse = await this.kernel.warehouse(trx, actor, row.warehouse_id);
        if (currentWarehouse.branch_id !== row.branch_id)
          conflict('Receipt warehouse lineage changed');
        if (row.reason_code_id)
          await this.kernel.reason(
            trx,
            actor,
            row.reason_code_id as string,
            row.notes as string | null,
            row.reference as string | null,
          );
        // Resolution uses database posting time, never client receipt time. Company/SKU
        // advisory locks serialize policy changes with this posting; evidence is append-only.
        const inspected = await this.lines(trx, actor, id);
        if (
          !(
            await sql`SELECT id FROM suppliers WHERE company_id=${actor.companyId} AND id=${row.supplier_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
              trx,
            )
          ).rows.length
        )
          conflict('Active receipt supplier is required');
        for (const line of inspected)
          await this.validateQuantities(trx, actor, {
            sku_id: line.sku_id,
            unit_id: line.unit_id as string,
            received_qty: line.received_qty as string,
            accepted_qty_base: line.accepted_qty_base,
            rejected_qty_base: line.rejected_qty_base,
          });
        const policyBySku = new Map<
          string,
          {
            id: string;
            version_no: number;
            batch_required: boolean;
            expiry_required: boolean;
            effective_from: Date;
            effective_to: Date | null;
            evaluated_at: Date;
          }
        >();
        const policySkus = [...new Set(inspected.map((line) => line.sku_id))].sort();
        for (const skuId of policySkus)
          await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sku-receipt-policy:${actor.companyId}:${skuId}`},0))`.execute(
            trx,
          );
        const evaluatedAt = (
          await sql<{ time: Date }>`SELECT clock_timestamp() AS time`.execute(trx)
        ).rows[0]!.time.toISOString();
        for (const skuId of policySkus) {
          const policies = await sql<{
            id: string;
            version_no: number;
            batch_required: boolean;
            expiry_required: boolean;
            effective_from: Date;
            effective_to: Date | null;
            evaluated_at: Date;
          }>`SELECT p.*,${evaluatedAt}::timestamptz AS evaluated_at FROM sku_receipt_policies p
        WHERE company_id=${actor.companyId} AND sku_id=${skuId} AND active AND deleted_at IS NULL AND effective_from<=${evaluatedAt}::timestamptz AND (effective_to IS NULL OR effective_to>${evaluatedAt}::timestamptz) FOR SHARE`.execute(
            trx,
          );
          if (policies.rows.length !== 1)
            conflict('Exactly one effective SKU receipt policy is required');
          policyBySku.set(skuId, policies.rows[0]!);
        }
        for (const line of inspected) {
          const policy = policyBySku.get(line.sku_id)!;
          if (policy.batch_required && !line.batch_no?.trim())
            throw AppError.validation(
              'batch_no',
              'BATCH_REQUIRED',
              'Effective SKU policy requires batch',
            );
          if (policy.expiry_required && !line.expiry_date)
            throw AppError.validation(
              'expiry_date',
              'EXPIRY_REQUIRED',
              'Effective SKU policy requires expiry',
            );
          if (line.reason_code_id)
            await this.kernel.reason(
              trx,
              actor,
              line.reason_code_id as string,
              row.notes as string | null,
              line.evidence_reference as string | null,
            );
        }
        const action =
          row.receipt_type === 'NON_PO'
            ? 'purchase.receipt.non_po'
            : (await this.excess(trx, actor, row))
              ? 'purchase.receipt.over_receive'
              : null;
        if (action === 'purchase.receipt.over_receive') {
          const configuration = await this.kernel.config(trx, actor, row.branch_id, 'OVER_RECEIPT');
          if (
            !configuration ||
            typeof configuration !== 'object' ||
            Array.isArray(configuration) ||
            typeof configuration.max_excess_qty_base !== 'string'
          )
            conflict('Over-receipt quantity tolerance remains unconfigured');
          const limit = decimal(configuration.max_excess_qty_base, 4);
          const beyond =
            await sql`SELECT p.id FROM purchase_order_items p JOIN (SELECT purchase_order_item_id,sum(accepted_qty_base) AS accepted FROM goods_receipt_items WHERE company_id=${actor.companyId} AND goods_receipt_id=${id} GROUP BY purchase_order_item_id) incoming ON incoming.purchase_order_item_id=p.id
        WHERE p.company_id=${actor.companyId} AND incoming.accepted+p.received_qty_base_cache-p.qty_base>${limit}::numeric`.execute(
              trx,
            );
          if (beyond.rows.length) conflict('Receipt exceeds effective over-receipt tolerance');
          if (!row.reason_code_id) conflict('Over-receipt reason is required');
          await this.kernel.reason(
            trx,
            actor,
            row.reason_code_id as string,
            row.notes as string | null,
            row.reference as string | null,
          );
        }
        if (action === 'purchase.receipt.non_po') {
          const config = await this.kernel.config(trx, actor, row.branch_id, 'NON_PO_ALLOWANCE');
          const value = (await this.lines(trx, actor, id)).reduce(
            (sum, line) =>
              add(sum, exactProduct(line.accepted_qty_base, 4, line.unit_cost, 6, 2), 2),
            '0.00',
          );
          if (
            !config ||
            typeof config !== 'object' ||
            Array.isArray(config) ||
            config.enabled !== true ||
            !Array.isArray(config.warehouse_ids) ||
            !config.warehouse_ids.includes(row.warehouse_id) ||
            typeof config.max_value !== 'string' ||
            scaled(value, 2) > scaled(config.max_value, 2)
          )
            conflict('Current non-PO allowance does not permit posting');
        }
        if (action) {
          const existing = row.approval_request_id
            ? await sql<{
                status: string;
                action_code: string;
              }>`SELECT status,action_code FROM approval_requests WHERE company_id=${actor.companyId} AND id=${row.approval_request_id}`.execute(
                trx,
              )
            : null;
          if (existing?.rows[0]?.status !== 'APPROVED' || existing.rows[0].action_code !== action) {
            if (row.status === 'PENDING_APPROVAL')
              conflict('Required receipt approval has not completed');
            await this.kernel.authorize(trx, actor, action, row.branch_id, row.warehouse_id);
            const approval = await this.requests.createWithinTransaction(
              trx,
              actor,
              `f4-gr:${randomUUID()}`,
              {
                subjectType: 'purchase.goods_receipt',
                subjectId: id,
                actionCode: action,
                proposedPayload: await this.snapshot(trx, actor, id),
                payloadSchemaVersion: 1,
                expectedSubjectVersion: row.version_no,
              },
            );
            await sql`UPDATE goods_receipts SET status='PENDING_APPROVAL',approval_request_id=${approval.id},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
              trx,
            );
            return json({ ...(await this.row(trx, actor, id)), approval }) as PurchasingRecord;
          }
        }
        // Record quantity variances against the locked pre-post PO progress. An
        // ordinary partial receipt need not invent a reason; when a reason is
        // supplied its shortage evidence is explicit. Over-receipt always has the
        // independently approved header reason validated above.
        if (row.purchase_order_id) {
          const variances = await sql<{
            line_id: string;
            short_qty: string;
            over_qty: string;
            reason_code_id: string | null;
            evidence_reference: string | null;
          }>`
        SELECT incoming.line_id,greatest(p.qty_base-p.received_qty_base_cache-incoming.received,0)::text AS short_qty,
          greatest(p.received_qty_base_cache+incoming.accepted-p.qty_base,0)::text AS over_qty,
          source.reason_code_id,source.evidence_reference
        FROM (SELECT purchase_order_item_id,(array_agg(id ORDER BY line_no))[1] AS line_id,
          sum(received_qty_base) AS received,sum(accepted_qty_base) AS accepted FROM goods_receipt_items
          WHERE company_id=${actor.companyId} AND goods_receipt_id=${id} GROUP BY purchase_order_item_id) incoming
        JOIN purchase_order_items p ON p.company_id=${actor.companyId} AND p.id=incoming.purchase_order_item_id
        JOIN goods_receipt_items source ON source.company_id=p.company_id AND source.id=incoming.line_id`.execute(
            trx,
          );
          for (const variance of variances.rows) {
            for (const [category, quantity] of [
              ['SHORT_RECEIPT', variance.short_qty],
              ['OVER_RECEIPT', variance.over_qty],
            ] as const) {
              const reason =
                category === 'OVER_RECEIPT'
                  ? row.reason_code_id
                  : (variance.reason_code_id ?? row.reason_code_id);
              if (scaled(quantity, 4) === 0n || !reason) continue;
              await this.kernel.reason(
                trx,
                actor,
                reason as string,
                row.notes as string | null,
                variance.evidence_reference,
              );
              await sql`INSERT INTO goods_receipt_discrepancies(id,company_id,goods_receipt_id,goods_receipt_item_id,category,quantity_base,reason_code_id,evidence_reference,created_by)
            VALUES(${randomUUID()},${actor.companyId},${id},${variance.line_id},${category},${quantity},${reason},${variance.evidence_reference},${actor.userId})`.execute(
                trx,
              );
            }
          }
        }
        for (const line of inspected) {
          const policy = policyBySku.get(line.sku_id)!;
          await sql`INSERT INTO goods_receipt_policy_evidence(id,company_id,goods_receipt_item_id,policy_id,policy_version_no,batch_required,expiry_required,effective_from,effective_to,evaluated_at,created_by)
        SELECT ${randomUUID()},p.company_id,${line.id},p.id,p.version_no,p.batch_required,p.expiry_required,p.effective_from,p.effective_to,${evaluatedAt}::timestamptz,${actor.userId}
        FROM sku_receipt_policies p WHERE p.company_id=${actor.companyId} AND p.id=${policy.id} AND p.version_no=${policy.version_no}`.execute(
            trx,
          );
        }
        const lines = inspected.filter((line) => scaled(line.accepted_qty_base, 4) > 0n);
        for (const line of lines) await this.validateLocation(trx, actor, row, line);
        const time = evaluatedAt;
        let postingId: string | null = null;
        if (lines.length) {
          const result = await this.inventory.postBatchWithinTransaction(
            trx,
            actor,
            `f4-gr-post:${id}`,
            lines.map((line) => ({
              posting_type: 'PURCHASE_RECEIPT',
              movement_type: 'PURCHASE_RECEIPT',
              stock_location_id: line.stock_location_id,
              sku_id: line.sku_id,
              quantity: line.accepted_qty_base,
              occurred_at: time,
              reference_type: 'GOODS_RECEIPT',
              reference_id: id,
              reference_line_id: line.id,
              unit_cost: line.unit_cost,
              correlation_id: actor.requestId,
            })),
          );
          postingId = result.posting_id;
        }
        await sql`UPDATE goods_receipts SET status='POSTED',inventory_posting_id=${postingId},posted_at=${time},posted_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        if (row.purchase_order_id) await this.recompute(trx, actor, row.purchase_order_id);
        const result = json(await this.row(trx, actor, id)) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'goods_receipt',
          id,
          'purchase.goods_receipt.posted',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
  async recompute(trx: PurchasingTransaction, actor: ActorContext, orderId: string): Promise<void> {
    const row = await this.orders.row(trx, actor, orderId, true);
    if (['CLOSED', 'CANCELLED'].includes(row.status))
      conflict('Terminal PO cannot have receipt progress changed');
    await sql`UPDATE purchase_order_items p SET received_qty_base_cache=(
      SELECT coalesce(sum(i.accepted_qty_base),0) FROM goods_receipt_items i JOIN goods_receipts r ON r.company_id=i.company_id AND r.id=i.goods_receipt_id
      WHERE i.company_id=p.company_id AND i.purchase_order_item_id=p.id AND r.status='POSTED')-(
      SELECT coalesce(sum(ri.quantity_base),0) FROM goods_receipt_reversal_items ri JOIN goods_receipt_reversals rr ON rr.company_id=ri.company_id AND rr.id=ri.reversal_id
      JOIN goods_receipt_items source ON source.company_id=ri.company_id AND source.id=ri.goods_receipt_item_id WHERE source.company_id=p.company_id AND source.purchase_order_item_id=p.id AND rr.status='POSTED')
      WHERE p.company_id=${actor.companyId} AND p.purchase_order_id=${orderId}`.execute(trx);
    const state = await sql<{
      status: string;
    }>`SELECT CASE WHEN bool_and(received_qty_base_cache>=qty_base) THEN 'RECEIVED' WHEN bool_or(received_qty_base_cache>0) THEN 'PARTIAL_RECEIVED' ELSE 'APPROVED' END AS status FROM purchase_order_items WHERE company_id=${actor.companyId} AND purchase_order_id=${orderId}`.execute(
      trx,
    );
    await sql`UPDATE purchase_orders SET status=${state.rows[0]!.status},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${orderId}`.execute(
      trx,
    );
    await this.kernel.evidence(
      trx,
      actor,
      'purchase.order',
      orderId,
      'purchase.order.receipt_progress_changed',
      json({ id: orderId, status: state.rows[0]!.status }),
      row.branch_id,
    );
  }
  async counter(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<ReversalRow> {
    const result =
      await sql<ReversalRow>`SELECT * FROM goods_receipt_reversals WHERE company_id=${actor.companyId} AND id=${id} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      );
    if (!result.rows[0])
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Receipt reversal not found');
    return result.rows[0];
  }
  async remaining(
    trx: PurchasingTransaction,
    actor: ActorContext,
    line: ReceiptLine,
  ): Promise<string> {
    const result = await sql<{
      reversed: string;
      disposed: string;
    }>`SELECT (SELECT coalesce(sum(i.quantity_base),0)::text FROM goods_receipt_reversal_items i JOIN goods_receipt_reversals r ON r.company_id=i.company_id AND r.id=i.reversal_id WHERE i.company_id=${actor.companyId} AND i.goods_receipt_item_id=${line.id} AND r.status='POSTED') AS reversed,
      (SELECT coalesce(sum(quantity_base),0)::text FROM purchase_return_physical_evidence WHERE company_id=${actor.companyId} AND goods_receipt_item_id=${line.id}) AS disposed`.execute(
      trx,
    );
    return remainingReversible(
      line.accepted_qty_base,
      result.rows[0]!.reversed,
      result.rows[0]!.disposed,
    );
  }
  async requestReversal(
    actor: ActorContext,
    receiptId: string,
    key: string,
    expected: number,
    input: ReversalInput,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.receipt.reverse',
      key,
      'receipt.reverse',
      { receiptId, expected, input },
      (trx) => this.scope(trx, actor, receiptId, 'purchase.receipt.reverse'),
      async (trx) => {
        const row = await this.row(trx, actor, receiptId);
        await this.lockReceiving(trx, actor, row);
        current(row, expected);
        if (row.status !== 'POSTED') conflict('Only posted receipts may be reversed');
        await this.kernel.reason(trx, actor, input.reason_code_id, input.reason);
        if (!input.reason.trim()) conflict('Reversal reason is required');
        if (
          new Set(input.lines.map((line) => line.goods_receipt_item_id)).size !== input.lines.length
        )
          conflict('Duplicate reversal line');
        const original = await this.lines(trx, actor, receiptId);
        const id = randomUUID(),
          number = await this.numbers.allocate(
            trx,
            actor,
            row.branch_id,
            'GOODS_RECEIPT_REVERSAL',
            id,
          );
        await sql`INSERT INTO goods_receipt_reversals(id,company_id,goods_receipt_id,document_no,reason_code_id,reason,created_by) VALUES(${id},${actor.companyId},${receiptId},${number},${input.reason_code_id},${input.reason},${actor.userId})`.execute(
          trx,
        );
        for (const item of input.lines) {
          const line = original.find((line) => line.id === item.goods_receipt_item_id);
          if (!line) conflict('Reversal line belongs to another receipt');
          assertReversible(item.quantity_base, await this.remaining(trx, actor, line));
          await sql`INSERT INTO goods_receipt_reversal_items(id,company_id,reversal_id,goods_receipt_item_id,quantity_base) VALUES(${randomUUID()},${actor.companyId},${id},${line.id},${decimal(item.quantity_base, 4, true)})`.execute(
            trx,
          );
        }
        const approval = await this.requests.createWithinTransaction(
          trx,
          actor,
          `f4-reverse:${id}`,
          {
            subjectType: 'purchase.goods_receipt',
            subjectId: id,
            actionCode: 'purchase.receipt.reverse',
            proposedPayload: await this.snapshot(trx, actor, id, true),
            payloadSchemaVersion: 1,
            expectedSubjectVersion: 1,
          },
        );
        await sql`UPDATE goods_receipt_reversals SET status='REQUESTED',approval_request_id=${approval.id},version_no=version_no+1 WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const result = json({
          ...(await this.counter(trx, actor, id)),
          approval,
        }) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.goods_receipt',
          id,
          'purchase.receipt.reversal_requested',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
  async activateReversal(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
  ): Promise<PurchasingRecord> {
    const preview = await this.counter(trx, actor, id);
    const receipt = await this.row(trx, actor, preview.goods_receipt_id);
    await this.lockReceiving(trx, actor, receipt);
    const counter = await this.counter(trx, actor, id, true);
    if (
      counter.status !== 'REQUESTED' ||
      receipt.status !== 'POSTED' ||
      !receipt.inventory_posting_id
    )
      conflict('Receipt reversal is ineligible');
    await this.kernel.reason(trx, actor, counter.reason_code_id, counter.reason);
    // F4 invoices are DRAFT-only and cannot form an AP obligation. If an additive
    // Finance implementation later posts a linked invoice, require its real
    // correction port rather than silently reversing that obligation.
    const financial =
      await sql`SELECT invoice.id FROM supplier_invoices invoice JOIN supplier_invoice_items item ON item.company_id=invoice.company_id AND item.supplier_invoice_id=invoice.id
      JOIN goods_receipt_items source ON source.company_id=item.company_id AND source.id=item.goods_receipt_item_id WHERE source.company_id=${actor.companyId} AND source.goods_receipt_id=${receipt.id} AND invoice.status<>'DRAFT' LIMIT 1`.execute(
        trx,
      );
    if (financial.rows.length)
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Posted Finance obligation requires a canonical cross-domain correction path',
      );
    const items = await sql<{
      id: string;
      goods_receipt_item_id: string;
      quantity_base: string;
    }>`SELECT id,goods_receipt_item_id,quantity_base::text FROM goods_receipt_reversal_items WHERE company_id=${actor.companyId} AND reversal_id=${id} ORDER BY goods_receipt_item_id`.execute(
      trx,
    );
    const original = await this.lines(trx, actor, receipt.id);
    const commands: InventoryPostingCommand[] = [];
    const time = new Date().toISOString();
    for (const item of items.rows) {
      const line = original.find((line) => line.id === item.goods_receipt_item_id);
      if (!line) conflict('Reversal original line lineage is invalid');
      assertReversible(item.quantity_base, await this.remaining(trx, actor, line));
      await this.validateLocation(trx, actor, receipt, line);
      // F2 balances have no batch/expiry dimension. Never silently substitute another batch.
      if (line.batch_no || line.expiry_date)
        throw new AppError(
          409,
          'DEPENDENCY_UNAVAILABLE',
          'Canonical batch/expiry stock allocation is required for physical reversal',
        );
      const ledger =
        await sql`SELECT id FROM inventory_ledger WHERE company_id=${actor.companyId} AND inventory_posting_id=${receipt.inventory_posting_id} AND reference_line_id=${line.id} AND sku_id=${line.sku_id} AND stock_location_id=${line.stock_location_id} AND qty_delta_base=${line.accepted_qty_base}::numeric`.execute(
          trx,
        );
      if (ledger.rows.length !== 1) conflict('Original Inventory posting lineage is inconsistent');
      commands.push({
        posting_type: 'REVERSAL',
        movement_type: 'REVERSAL',
        stock_location_id: line.stock_location_id,
        sku_id: line.sku_id,
        quantity: `-${decimal(item.quantity_base, 4, true)}`,
        occurred_at: time,
        reference_type: 'GOODS_RECEIPT_REVERSAL',
        reference_id: id,
        reference_line_id: item.id,
        reason_code_id: counter.reason_code_id,
        reversal_of_id: receipt.inventory_posting_id,
        unit_cost: line.unit_cost,
        correlation_id: actor.requestId,
      });
    }
    if (!commands.length) conflict('Reversal must contain eligible accepted lines');
    const posted = await this.inventory.postBatchWithinTransaction(
      trx,
      actor,
      `f4-reverse-post:${id}`,
      commands,
    );
    await sql`UPDATE goods_receipt_reversals SET status='POSTED',inventory_posting_id=${posted.posting_id},posted_at=${time},posted_by=${actor.userId},version_no=version_no+1 WHERE company_id=${actor.companyId} AND id=${id}`.execute(
      trx,
    );
    if (receipt.purchase_order_id) await this.recompute(trx, actor, receipt.purchase_order_id);
    return json({
      ...(await this.counter(trx, actor, id)),
      source_goods_receipt_id: receipt.id,
      original_inventory_posting_id: receipt.inventory_posting_id,
      lines: items.rows,
      inventory_posting: posted,
    }) as PurchasingRecord;
  }
}
