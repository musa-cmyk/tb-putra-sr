import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { ApprovalActionService } from '../approvals/approval-action.service.js';
import { DocumentNumberService } from './document-number.service.js';
import {
  PurchasingKernel,
  conflict,
  current,
  json,
  type PurchasingRecord,
  type PurchasingTransaction,
} from './purchasing-kernel.service.js';
import { add, decimal, exactProduct, scaled, subtract } from './purchasing-quantity.js';
import type { OrderInput } from './purchasing.schemas.js';

export interface OrderRow extends PurchasingRecord {
  id: string;
  company_id: string;
  branch_id: string;
  warehouse_id: string;
  supplier_id: string;
  status: string;
  version_no: number;
  approval_request_id: string | null;
}
@Injectable()
export class PurchaseOrderService {
  constructor(
    readonly kernel: PurchasingKernel,
    private readonly numbers: DocumentNumberService,
    private readonly approvals: ApprovalRequestService,
    private readonly actions: ApprovalActionService,
  ) {}
  async approve(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
    approvalExpected: number,
  ) {
    const row = await this.kernel.db.transaction().execute(async (trx) => {
      const value = await this.row(trx, actor, id);
      await this.kernel.authorize(
        trx,
        actor,
        'purchase.order.approve',
        value.branch_id,
        value.warehouse_id,
      );
      return value;
    });
    if (!row.approval_request_id) conflict('PO has no canonical approval request');
    return this.actions.record(
      actor,
      row.approval_request_id,
      key,
      { action: 'APPROVE', expectedVersion: approvalExpected },
      {
        subjectType: 'purchase.order',
        subjectId: id,
        expectedVersion: expected,
        permission: 'purchase.order.approve',
      },
    );
  }
  async validateMasters(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
  ): Promise<void> {
    const row = await this.row(trx, actor, id);
    const warehouse = await this.kernel.warehouse(trx, actor, row.warehouse_id);
    if (warehouse.branch_id !== row.branch_id) conflict('PO warehouse/branch lineage changed');
    if (
      !(
        await sql`SELECT id FROM suppliers WHERE company_id=${actor.companyId} AND id=${row.supplier_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
          trx,
        )
      ).rows.length
    )
      conflict('Active supplier is required');
    const lines = (
      await sql<{
        sku_id: string;
        sku_unit_id: string;
        unit_id: string;
        qty: string;
        conversion_to_base: string;
        qty_base: string;
        unit_price: string;
        discount_amount: string;
        tax_amount: string;
        line_total: string;
      }>`SELECT * FROM purchase_order_items WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY line_no`.execute(
        trx,
      )
    ).rows;
    if (!lines.length) conflict('PO requires lines');
    let subtotal = '0.00',
      discount = '0.00',
      tax = '0.00';
    for (const line of lines) {
      const unit = (
        await sql<{
          conversion_to_base: string;
          decimal_scale: number;
        }>`SELECT u.conversion_to_base::text,unit.decimal_scale FROM sku_units u
        JOIN product_skus s ON s.company_id=u.company_id AND s.id=u.sku_id JOIN products product ON product.company_id=s.company_id AND product.id=s.product_id JOIN units base ON base.company_id=s.company_id AND base.id=s.base_unit_id JOIN units unit ON unit.company_id=u.company_id AND unit.id=u.unit_id
        WHERE u.company_id=${actor.companyId} AND u.id=${line.sku_unit_id} AND u.sku_id=${line.sku_id} AND u.unit_id=${line.unit_id} AND u.active AND u.deleted_at IS NULL AND u.allow_purchase
          AND u.effective_from<=now() AND (u.effective_to IS NULL OR u.effective_to>now()) AND s.active AND s.purchase_enabled AND s.deleted_at IS NULL AND product.active AND product.deleted_at IS NULL AND base.active AND base.deleted_at IS NULL AND unit.active AND unit.deleted_at IS NULL FOR SHARE OF u,s,unit,product,base`.execute(
          trx,
        )
      ).rows[0];
      if (!unit || scaled(unit.conversion_to_base, 8) !== scaled(line.conversion_to_base, 8))
        conflict('Effective purchase SKU/UOM snapshot is no longer valid');
      const qty = decimal(line.qty, 4, true);
      if (scaled(qty, 4) % 10n ** BigInt(4 - unit.decimal_scale) !== 0n)
        throw AppError.validation(
          'qty',
          'DECIMAL_SCALE_EXCEEDED',
          'Quantity exceeds purchase unit precision',
        );
      if (exactProduct(qty, 4, line.conversion_to_base, 8, 4) !== decimal(line.qty_base, 4, true))
        conflict('PO base quantity differs from frozen conversion');
      const gross = exactProduct(qty, 4, decimal(line.unit_price, 2), 2, 2),
        net = add(
          subtract(gross, decimal(line.discount_amount, 2), 2),
          decimal(line.tax_amount, 2),
          2,
        );
      if (scaled(line.discount_amount, 2) > scaled(gross, 2) || net !== decimal(line.line_total, 2))
        conflict('PO commercial line totals are invalid');
      if (scaled(line.tax_amount, 2) > 0n) {
        const config = await this.kernel.config(trx, actor, row.branch_id, 'TAX');
        if (
          !config ||
          typeof config !== 'object' ||
          Array.isArray(config) ||
          config.mode !== 'EXPLICIT_AMOUNT'
        )
          conflict('Applicable tax configuration is unavailable');
      }
      subtotal = add(subtotal, gross, 2);
      discount = add(discount, line.discount_amount, 2);
      tax = add(tax, line.tax_amount, 2);
    }
    if (
      subtotal !== row.subtotal ||
      discount !== row.discount_total ||
      tax !== row.tax_total ||
      add(subtract(subtotal, discount, 2), tax, 2) !== row.grand_total
    )
      conflict('PO commercial totals differ from snapshot');
  }
  async row(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    lock = false,
  ): Promise<OrderRow> {
    const result =
      await sql<OrderRow>`SELECT * FROM purchase_orders WHERE company_id=${actor.companyId} AND id=${id} ${lock ? sql`FOR UPDATE` : sql``}`.execute(
        trx,
      );
    if (!result.rows[0]) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Purchase order not found');
    return result.rows[0];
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
  async snapshot(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
  ): Promise<PurchasingRecord> {
    const row = await this.row(trx, actor, id);
    const lines =
      await sql<PurchasingRecord>`SELECT id,line_no,sku_id,unit_id,sku_unit_id,description_snapshot,qty::text,conversion_to_base::text,qty_base::text,
      unit_price::text,discount_amount::text,tax_amount::text,line_total::text FROM purchase_order_items WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY line_no`.execute(
        trx,
      );
    // No mutable lifecycle, receipt cache or active supplier data enters the commercial snapshot.
    const commercial = { ...row };
    for (const field of [
      'status',
      'version_no',
      'approval_request_id',
      'updated_at',
      'updated_by',
      'close_reason',
      'cancel_reason',
    ])
      delete commercial[field];
    return json({ ...commercial, lines: lines.rows }) as PurchasingRecord;
  }
  async detail(actor: ActorContext, id: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.scope(trx, actor, id, 'purchase.order.read');
      const row = await this.row(trx, actor, id);
      const lines =
        await sql<PurchasingRecord>`SELECT *,greatest(qty_base-received_qty_base_cache,0)::text AS remaining_qty_base FROM purchase_order_items WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY line_no`.execute(
          trx,
        );
      const sent =
        await sql<PurchasingRecord>`SELECT * FROM purchase_order_communications WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY sent_at,id`.execute(
          trx,
        );
      const approval = row.approval_request_id
        ? await sql<PurchasingRecord>`SELECT id,status,version_no,decision_at FROM approval_requests WHERE company_id=${actor.companyId} AND id=${row.approval_request_id}`.execute(
            trx,
          )
        : null;
      const receipts = (await this.kernel.access.hasPermission(actor, 'purchase.receipt.read', trx))
        ? await sql<PurchasingRecord>`SELECT id,document_no,status,inventory_posting_id FROM goods_receipts WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY created_at,id`.execute(
            trx,
          )
        : null;
      const invoices = (await this.kernel.access.hasPermission(actor, 'payable.invoice.read', trx))
        ? await sql<PurchasingRecord>`SELECT id,supplier_invoice_no,status,match_status,original_amount FROM supplier_invoices WHERE company_id=${actor.companyId} AND purchase_order_id=${id} ORDER BY created_at,id`.execute(
            trx,
          )
        : null;
      return json({
        ...row,
        lines: lines.rows,
        sent_evidence: sent.rows,
        approval_status: approval?.rows[0]?.status ?? null,
        receipt_history: receipts?.rows ?? [],
        invoice_history: invoices?.rows ?? [],
      }) as PurchasingRecord;
    });
  }
  async save(
    actor: ActorContext,
    key: string,
    input: OrderInput,
    id?: string,
    expected?: number,
  ): Promise<PurchasingRecord> {
    const permission = id ? 'purchase.order.update' : 'purchase.order.create';
    return this.kernel.command(
      actor,
      permission,
      key,
      'order.save',
      { id: id ?? null, expected: expected ?? null, input },
      async (trx) => {
        const warehouse = await this.kernel.warehouse(trx, actor, input.warehouse_id);
        await this.kernel.authorize(
          trx,
          actor,
          permission,
          warehouse.branch_id,
          input.warehouse_id,
        );
        if (id) await this.scope(trx, actor, id, permission);
      },
      async (trx) => {
        const warehouse = await this.kernel.warehouse(trx, actor, input.warehouse_id);
        const orderId = id ?? randomUUID();
        if (id) {
          const old = await this.row(trx, actor, id, true);
          current(old, expected!);
          if (!['DRAFT', 'RETURNED'].includes(old.status))
            conflict('PO can be revised only in DRAFT or RETURNED');
          const downstream =
            await sql`SELECT id FROM goods_receipts WHERE company_id=${actor.companyId} AND purchase_order_id=${id} LIMIT 1`.execute(
              trx,
            );
          if (downstream.rows.length)
            conflict('Downstream receipt evidence prevents commercial revision');
        }
        const supplier =
          await sql<PurchasingRecord>`SELECT id,supplier_no,name,address_json,default_payment_term_days FROM suppliers WHERE company_id=${actor.companyId} AND id=${input.supplier_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
            trx,
          );
        if (!supplier.rows[0]) conflict('Active supplier is required');
        let subtotal = '0.00',
          discount = '0.00',
          tax = '0.00';
        const lines: PurchasingRecord[] = [];
        for (const [index, line] of input.lines.entries()) {
          const units = await sql<{
            unit_id: string;
            conversion_to_base: string;
            description: string;
            decimal_scale: number;
          }>`SELECT u.unit_id,u.conversion_to_base::text,s.sku AS description,unit.decimal_scale FROM sku_units u
          JOIN product_skus s ON s.company_id=u.company_id AND s.id=u.sku_id JOIN products product ON product.company_id=s.company_id AND product.id=s.product_id JOIN units base ON base.company_id=s.company_id AND base.id=s.base_unit_id JOIN units unit ON unit.company_id=u.company_id AND unit.id=u.unit_id
          WHERE u.company_id=${actor.companyId} AND u.id=${line.sku_unit_id} AND u.sku_id=${line.sku_id} AND u.active AND u.deleted_at IS NULL
          AND u.allow_purchase AND u.effective_from<=now() AND (u.effective_to IS NULL OR u.effective_to>now()) AND s.active AND s.purchase_enabled AND s.deleted_at IS NULL AND product.active AND product.deleted_at IS NULL AND base.active AND base.deleted_at IS NULL AND unit.active AND unit.deleted_at IS NULL FOR SHARE OF u,s,unit,product,base`.execute(
            trx,
          );
          const unit = units.rows[0];
          if (!unit) conflict('Effective purchase-allowed SKU unit is required');
          const quantity = decimal(line.qty, 4, true),
            price = decimal(line.unit_price, 2),
            lineDiscount = decimal(line.discount_amount, 2),
            lineTax = decimal(line.tax_amount, 2);
          if (scaled(quantity, 4) % 10n ** BigInt(4 - unit.decimal_scale) !== 0n)
            throw AppError.validation(
              'qty',
              'DECIMAL_SCALE_EXCEEDED',
              'Quantity exceeds purchase unit precision',
            );
          // Commercial tax facts are explicit; nonzero tax requires an effective approved rule, never a default rate.
          if (scaled(lineTax, 2) > 0n) {
            const config = await this.kernel.config(trx, actor, warehouse.branch_id, 'TAX');
            if (
              !config ||
              typeof config !== 'object' ||
              Array.isArray(config) ||
              config.mode !== 'EXPLICIT_AMOUNT'
            )
              conflict('Applicable tax calculation configuration is not implemented');
          }
          const gross = exactProduct(quantity, 4, price, 2, 2);
          if (scaled(lineDiscount, 2) > scaled(gross, 2))
            conflict('Line discount exceeds gross value');
          const total = add(subtract(gross, lineDiscount, 2), lineTax, 2);
          subtotal = add(subtotal, gross, 2);
          discount = add(discount, lineDiscount, 2);
          tax = add(tax, lineTax, 2);
          lines.push({
            id: randomUUID(),
            line_no: index + 1,
            sku_id: line.sku_id,
            sku_unit_id: line.sku_unit_id,
            unit_id: unit.unit_id,
            description_snapshot: unit.description,
            qty: quantity,
            conversion_to_base: unit.conversion_to_base,
            qty_base: exactProduct(quantity, 4, unit.conversion_to_base, 8, 4),
            unit_price: price,
            discount_amount: lineDiscount,
            tax_amount: lineTax,
            line_total: total,
          });
        }
        const total = add(subtract(subtotal, discount, 2), tax, 2);
        if (!id) {
          const number = await this.numbers.allocate(
            trx,
            actor,
            warehouse.branch_id,
            'PURCHASE_ORDER',
            orderId,
          );
          await sql`INSERT INTO purchase_orders(id,company_id,branch_id,warehouse_id,supplier_id,document_no,order_date,expected_date,currency_code,payment_term_days,subtotal,discount_total,tax_total,grand_total,supplier_snapshot_json,notes,created_by)
          VALUES(${orderId},${actor.companyId},${warehouse.branch_id},${input.warehouse_id},${input.supplier_id},${number},${input.order_date},${input.expected_date},${input.currency_code},${input.payment_term_days},${subtotal},${discount},${tax},${total},${JSON.stringify(supplier.rows[0])}::jsonb,${input.notes},${actor.userId})`.execute(
            trx,
          );
        } else {
          await sql`UPDATE purchase_orders SET branch_id=${warehouse.branch_id},warehouse_id=${input.warehouse_id},supplier_id=${input.supplier_id},order_date=${input.order_date},expected_date=${input.expected_date},currency_code=${input.currency_code},payment_term_days=${input.payment_term_days},subtotal=${subtotal},discount_total=${discount},tax_total=${tax},grand_total=${total},supplier_snapshot_json=${JSON.stringify(supplier.rows[0])}::jsonb,notes=${input.notes},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${orderId}`.execute(
            trx,
          );
          await sql`DELETE FROM purchase_order_items WHERE company_id=${actor.companyId} AND purchase_order_id=${orderId}`.execute(
            trx,
          );
        }
        for (const line of lines)
          await sql`INSERT INTO purchase_order_items(id,company_id,purchase_order_id,line_no,sku_id,unit_id,sku_unit_id,description_snapshot,qty,conversion_to_base,qty_base,unit_price,discount_amount,tax_amount,line_total)
        VALUES(${line.id},${actor.companyId},${orderId},${line.line_no},${line.sku_id},${line.unit_id},${line.sku_unit_id},${line.description_snapshot},${line.qty},${line.conversion_to_base},${line.qty_base},${line.unit_price},${line.discount_amount},${line.tax_amount},${line.line_total})`.execute(
            trx,
          );
        const result = json(await this.row(trx, actor, orderId)) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.order',
          orderId,
          id ? 'purchase.order.updated' : 'purchase.order.created',
          { ...result, commercial_snapshot: await this.snapshot(trx, actor, orderId) },
          warehouse.branch_id,
        );
        return result;
      },
    );
  }
  async submit(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.order.submit',
      key,
      'order.submit',
      { id, expected },
      (trx) => this.scope(trx, actor, id, 'purchase.order.submit'),
      async (trx) => {
        const row = await this.row(trx, actor, id, true);
        current(row, expected);
        if (!['DRAFT', 'RETURNED'].includes(row.status))
          conflict('PO is not editable for submission');
        await this.validateMasters(trx, actor, id);
        const approval = await this.approvals.createWithinTransaction(
          trx,
          actor,
          `f4-po:${randomUUID()}`,
          {
            subjectType: 'purchase.order',
            subjectId: id,
            actionCode: 'purchase.order.approve',
            payloadSchemaVersion: 1,
            proposedPayload: await this.snapshot(trx, actor, id),
            expectedSubjectVersion: row.version_no,
            ...(row.status === 'RETURNED' && row.approval_request_id
              ? { supersedesApprovalRequestId: row.approval_request_id }
              : {}),
          },
        );
        await sql`UPDATE purchase_orders SET status='REQUESTED',approval_request_id=${approval.id},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const result = json({ ...(await this.row(trx, actor, id)), approval }) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.order',
          id,
          'purchase.order.submitted',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
  async markSent(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
    reference: string | null,
    note: string | null,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.order.send',
      key,
      'order.send',
      { id, expected, reference, note },
      (trx) => this.scope(trx, actor, id, 'purchase.order.send'),
      async (trx) => {
        const row = await this.row(trx, actor, id, true);
        current(row, expected);
        if (row.status !== 'APPROVED') conflict('Only approved PO can be marked sent');
        if (
          !(
            await sql`SELECT id FROM suppliers WHERE company_id=${actor.companyId} AND id=${row.supplier_id} AND active AND deleted_at IS NULL FOR SHARE`.execute(
              trx,
            )
          ).rows.length
        )
          conflict('Active supplier is required before sending');
        const result =
          await sql<PurchasingRecord>`INSERT INTO purchase_order_communications(id,company_id,branch_id,purchase_order_id,sent_by,reference,note,correlation_id)
        VALUES(${randomUUID()},${actor.companyId},${row.branch_id},${id},${actor.userId},${reference},${note},${actor.requestId}) RETURNING *`.execute(
            trx,
          );
        const evidence = json(result.rows[0]) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.order',
          id,
          'purchase.order.sent',
          evidence,
          row.branch_id,
        );
        return evidence;
      },
    );
  }
  async close(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
    reason: string,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.order.close',
      key,
      'order.close',
      { id, expected, reason },
      (trx) => this.scope(trx, actor, id, 'purchase.order.close'),
      async (trx) => {
        const row = await this.row(trx, actor, id, true);
        current(row, expected);
        if (!['PARTIAL_RECEIVED', 'RECEIVED'].includes(row.status))
          conflict('Only partially or fully received PO can close');
        if (!reason.trim()) conflict('Close reason is mandatory');
        await sql`UPDATE purchase_orders SET status='CLOSED',close_reason=${reason},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const result = json(await this.row(trx, actor, id)) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.order',
          id,
          'purchase.order.closed',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
  async cancel(
    actor: ActorContext,
    id: string,
    key: string,
    expected: number,
    reason: string,
  ): Promise<PurchasingRecord> {
    return this.kernel.command(
      actor,
      'purchase.order.cancel',
      key,
      'order.cancel',
      { id, expected, reason },
      (trx) => this.scope(trx, actor, id, 'purchase.order.cancel'),
      async (trx) => {
        // Approval actions lock request before subject. Keep the same order here.
        const preview = await this.row(trx, actor, id);
        if (preview.approval_request_id)
          await sql`SELECT id FROM approval_requests WHERE company_id=${actor.companyId} AND id=${preview.approval_request_id} FOR UPDATE`.execute(
            trx,
          );
        const row = await this.row(trx, actor, id, true);
        current(row, expected);
        if (!['DRAFT', 'RETURNED', 'REQUESTED', 'APPROVED'].includes(row.status))
          conflict('PO cannot be cancelled in this state');
        if (!reason.trim()) conflict('Cancellation reason is mandatory');
        const receipt =
          await sql`SELECT id FROM goods_receipts WHERE company_id=${actor.companyId} AND purchase_order_id=${id} LIMIT 1`.execute(
            trx,
          );
        const invoice =
          await sql`SELECT id FROM supplier_invoices WHERE company_id=${actor.companyId} AND purchase_order_id=${id} LIMIT 1`.execute(
            trx,
          );
        if (receipt.rows.length || invoice.rows.length)
          conflict('Downstream receipt or invoice evidence prevents cancellation');
        if (row.status === 'REQUESTED' && row.approval_request_id) {
          const request = await sql<{
            status: string;
            version_no: number;
          }>`SELECT status,version_no FROM approval_requests WHERE company_id=${actor.companyId} AND id=${row.approval_request_id}`.execute(
            trx,
          );
          if (['PENDING', 'IN_REVIEW'].includes(request.rows[0]?.status ?? '')) {
            const outcome = await this.actions.cancelForDomainWithinTransaction(
              trx,
              actor,
              row.approval_request_id,
              request.rows[0]!.version_no,
              reason,
            );
            if (outcome === 'EXPIRED') return { __approval_expired: true };
          }
        }
        await sql`UPDATE purchase_orders SET status='CANCELLED',cancel_reason=${reason},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}`.execute(
          trx,
        );
        const result = json(await this.row(trx, actor, id)) as PurchasingRecord;
        await this.kernel.evidence(
          trx,
          actor,
          'purchase.order',
          id,
          'purchase.order.cancelled',
          result,
          row.branch_id,
        );
        return result;
      },
    );
  }
}
