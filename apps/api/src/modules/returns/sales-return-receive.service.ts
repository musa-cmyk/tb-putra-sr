import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import { roundHalfUp } from '../inventory/inventory-costing.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesReturnService } from './sales-return.service.js';

// RET-04/05 (Owner decision 2026-12-03): the approved return's goods are received and sorted at
// once, by the warehouse or the counter cashier (`return.sales.receive`).
// - SELLABLE: back to the sale line's stock location as free stock (SALES_RETURN_SELLABLE).
// - DAMAGED: to the branch's system "barang rusak" location, never sellable (SALES_RETURN_DAMAGED).
// Both come in at the cost the goods left with (the SALE_ISSUE ledger of that sale line), so the
// return reverses the cost of goods sold exactly. RET-07 (Owner 2026-12-04): the customer brings
// every returned item, so one receipt takes in the whole return and it becomes RECEIVED; a return
// whose goods were not brought is cancelled instead. No money moves here.

type Trx = Transaction<DatabaseSchema>;
export const SALES_RETURN_RECEIVE = 'return.sales.receive';

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const qty = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,4})?$/u, 'Jumlah tidak valid')
  .refine((v) => Number(v) > 0, 'Jumlah harus lebih dari 0');
export const salesReturnReceiveInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    note: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(500))
      .nullish()
      .transform((v) => v ?? null),
    items: z
      .array(
        z
          .object({
            sales_return_item_id: uuid,
            condition: z.enum(['SELLABLE', 'DAMAGED']),
            qty,
          })
          .strict(),
      )
      .min(1)
      .max(200)
      .refine(
        (items) =>
          new Set(items.map((i) => `${i.sales_return_item_id}:${i.condition}`)).size ===
          items.length,
        'Setiap barang hanya boleh sekali per kondisi',
      ),
  })
  .strict();

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const trimQty = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);

type Line = {
  id: string;
  line_no: number;
  sku_id: string;
  description: string;
  unit: string;
  requested: string;
  received: string;
  sales_order_item_id: string;
  stock_location_id: string;
  warehouse_id: string | null;
};

/** Average cost (scale 6) the goods left with: issue value / issue quantity, HALF_UP. */
export function issueUnitCost(issuedQty: string | null, issuedValue: string | null) {
  if (issuedQty === null || issuedValue === null) return null;
  const q = -scaled(issuedQty, 4),
    v = -scaled(issuedValue, 2);
  if (q <= 0n || v < 0n) return null;
  return formatted(roundHalfUp(v * 100_000_000n, q), 6);
}

@Injectable()
export class SalesReturnReceiveService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(InventoryPostingService) readonly posting: InventoryPostingService,
    @Inject(SalesReturnService) readonly returns: SalesReturnService,
  ) {}

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Retur sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  /** RET-04/05: receive and sort the goods of an approved return. */
  async receive(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = salesReturnReceiveInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, SALES_RETURN_RECEIVE, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin menerima barang retur diperlukan.');
      const scopes = await this.access.scopes(actor, trx);
      const found = await this.returns.row(trx, actor.companyId, id).catch(() => null);
      if (!found || !this.access.isContextAllowed(scopes, actor.companyId, found.branch_id))
        throw new AppError(404, 'NOT_FOUND', 'Retur penjualan tidak ditemukan.');
      await this.returns.lock(trx, actor.companyId, id);
      const row = await this.returns.row(trx, actor.companyId, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: SALES_RETURN_RECEIVE,
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (row.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Retur sudah berubah; muat ulang.');
      if (row.status !== 'APPROVED' && row.status !== 'RECEIVING')
        throw conflict(
          row.status === 'RECEIVED'
            ? 'Semua barang retur ini sudah diterima.'
            : 'Barang hanya bisa diterima setelah retur disetujui Pemeriksa.',
        );
      const invoice = (
        await sql<{
          open: boolean;
        }>`SELECT (i.status IN ('POSTED','LOCKED') AND s.status='POSTED') AS open
          FROM sales_invoices i JOIN sales_orders s ON s.company_id=i.company_id AND s.id=i.sales_order_id
          WHERE i.company_id=${actor.companyId} AND i.id=${row.sales_invoice_id}::uuid`.execute(trx)
      ).rows[0];
      if (!invoice?.open) throw conflict('Faktur retur ini sudah dibatalkan.');

      const lines = new Map(
        (
          await sql<Line>`SELECT x.id,x.line_no,x.sku_id,ii.description,u.name AS unit,
              x.requested_qty_base::text AS requested,x.received_qty_base::text AS received,
              x.sales_order_item_id,oi.stock_location_id,loc.warehouse_id
            FROM sales_return_items x
            JOIN sales_invoice_items ii ON ii.company_id=x.company_id AND ii.id=x.sales_invoice_item_id
            JOIN sales_order_items oi ON oi.company_id=x.company_id AND oi.id=x.sales_order_item_id
            JOIN stock_locations loc ON loc.company_id=oi.company_id AND loc.id=oi.stock_location_id
            JOIN product_skus k ON k.company_id=x.company_id AND k.id=x.sku_id
            JOIN units u ON u.company_id=k.company_id AND u.id=k.base_unit_id
            WHERE x.company_id=${actor.companyId} AND x.sales_return_id=${id}::uuid
            ORDER BY x.line_no FOR UPDATE OF x`.execute(trx)
        ).rows.map((l) => [l.id, l]),
      );
      const taking = new Map<string, bigint>();
      const items = input.items.map((item, index) => {
        const line = lines.get(item.sales_return_item_id);
        const field = `items.${index}`;
        if (!line)
          throw AppError.validation(
            `${field}.sales_return_item_id`,
            'LINE_UNKNOWN',
            'Barang ini tidak ada di retur.',
          );
        const q = scaled(item.qty, 4);
        const total = (taking.get(line.id) ?? 0n) + q;
        const left = scaled(line.requested, 4) - scaled(line.received, 4);
        if (total > left)
          throw AppError.validation(
            `${field}.qty`,
            'QTY_EXCEEDS',
            left > 0n
              ? `${line.description}: paling banyak ${trimQty(formatted(left, 4))} ${line.unit} lagi.`
              : `${line.description}: semua jumlahnya sudah diterima.`,
          );
        taking.set(line.id, total);
        if (
          item.condition === 'SELLABLE' &&
          !this.access.isContextAllowed(scopes, actor.companyId, row.branch_id, line.warehouse_id)
        )
          throw new AppError(
            403,
            'SCOPE_FORBIDDEN',
            `${line.description}: Anda tidak punya akses ke gudang barang ini.`,
          );
        return { ...item, line, qty: formatted(q, 4) };
      });

      // RET-07 (Owner 2026-12-04): the customer brings every returned item, all at once.
      for (const line of lines.values()) {
        const left = scaled(line.requested, 4) - scaled(line.received, 4);
        const got = taking.get(line.id) ?? 0n;
        if (got !== left)
          throw AppError.validation(
            'items',
            'RETURN_INCOMPLETE',
            `Pelanggan harus membawa semua barang retur. ${line.description}: perlu ${trimQty(formatted(left, 4))} ${line.unit}, tercatat ${trimQty(formatted(got, 4))} ${line.unit}.`,
          );
      }
      const damaged = items.some((i) => i.condition === 'DAMAGED')
        ? await this.damagedLocation(trx, actor, row.branch_id)
        : null;
      const costs = new Map<string, string | null>();
      for (const line of new Set(items.map((i) => i.line))) {
        const issued = (
          await sql<{ q: string | null; v: string | null; known: boolean | null }>`SELECT
              sum(l.qty_delta_base)::text AS q,sum(l.value_delta)::text AS v,
              bool_and(l.value_delta IS NOT NULL) AS known
            FROM inventory_ledger l
            WHERE l.company_id=${actor.companyId} AND l.movement_type='SALE_ISSUE' AND l.sku_id=${line.sku_id}::uuid
              AND ((l.reference_type='SALES_INVOICE' AND l.reference_id=${row.sales_invoice_id}::uuid
                    AND l.reference_line_id=${line.sales_order_item_id}::uuid)
                OR l.id IN (SELECT ci.issue_ledger_id FROM delivery_order_completion_items ci
                  JOIN delivery_order_items d ON d.company_id=ci.company_id AND d.id=ci.delivery_order_item_id
                  WHERE ci.company_id=${actor.companyId}
                    AND d.sales_order_item_id=${line.sales_order_item_id}::uuid))`.execute(trx)
        ).rows[0];
        costs.set(line.id, issued?.known ? issueUnitCost(issued.q, issued.v) : null);
      }

      const receiptId = randomUUID(),
        at = new Date(),
        occurred = at.toISOString();
      const itemIds = items.map(() => randomUUID());
      const posted = await this.posting.postBatchWithinTransaction(
        trx,
        actor,
        `sales-return-receipt:${receiptId}`,
        items.map((item, index) => ({
          posting_type: 'SALES_RETURN' as const,
          movement_type:
            item.condition === 'SELLABLE'
              ? ('SALES_RETURN_SELLABLE' as const)
              : ('SALES_RETURN_DAMAGED' as const),
          stock_location_id: item.condition === 'SELLABLE' ? item.line.stock_location_id : damaged!,
          sku_id: item.line.sku_id,
          quantity: item.qty,
          occurred_at: occurred,
          reference_type: 'SALES_RETURN_RECEIPT',
          reference_id: receiptId,
          reference_line_id: itemIds[index]!,
          unit_cost: costs.get(item.line.id) ?? null,
          correlation_id: id,
        })),
      );
      const after = [...lines.values()].map((l) => ({
        ...l,
        now: scaled(l.received, 4) + (taking.get(l.id) ?? 0n),
      }));
      const status = after.every((l) => l.now === scaled(l.requested, 4))
        ? ('RECEIVED' as const)
        : ('RECEIVING' as const);
      await sql`INSERT INTO sales_return_receipts(id,company_id,sales_return_id,inventory_posting_id,
          return_version_before,return_version_after,status_after,note,actor_id,received_at)
        VALUES(${receiptId},${actor.companyId},${id}::uuid,${posted.posting_id}::uuid,${row.version_no},
          ${row.version_no + 1},${status},${input.note},${actor.userId},${at})`.execute(trx);
      for (const [index, item] of items.entries())
        await sql`INSERT INTO sales_return_receipt_items(id,company_id,sales_return_receipt_id,
            sales_return_item_id,condition_code,qty_base,stock_location_id,ledger_id)
          VALUES(${itemIds[index]!},${actor.companyId},${receiptId},${item.line.id}::uuid,${item.condition},
            ${item.qty}::numeric,${posted.lines[index]!.stock_location_id}::uuid,
            ${posted.lines[index]!.ledger_id}::uuid)`.execute(trx);
      for (const line of after.filter((l) => taking.has(l.id)))
        await sql`UPDATE sales_return_items x SET received_qty_base=${formatted(line.now, 4)}::numeric,
            condition_code=(SELECT CASE WHEN bool_or(ri.condition_code='SELLABLE') AND bool_or(ri.condition_code='DAMAGED')
                THEN 'MIXED' WHEN bool_or(ri.condition_code='SELLABLE') THEN 'SELLABLE' ELSE 'DAMAGED' END
              FROM sales_return_receipt_items ri WHERE ri.company_id=x.company_id AND ri.sales_return_item_id=x.id)
          WHERE x.company_id=${actor.companyId} AND x.id=${line.id}::uuid`.execute(trx);
      await sql`UPDATE sales_returns SET status=${status},version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      const result = {
        id,
        document_no: row.document_no,
        status,
        version_no: row.version_no + 1,
        receipt_id: receiptId,
        received_at: occurred,
        inventory_posting_id: posted.posting_id,
        lines: items.map((item) => ({
          line_no: item.line.line_no,
          description: item.line.description,
          condition: item.condition,
          qty: item.qty,
        })),
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.return.received',
        entityType: 'sales_return',
        entityId: id,
        requestId: actor.requestId,
        branchId: row.branch_id,
        before: record({ status: row.status, version_no: row.version_no }),
        after: record(result),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_return',
        aggregateId: id,
        eventType: 'sales.return.received',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'sales_return',
        resourceId: id,
      });
      return json(result);
    });
  }

  /**
   * The branch's system "barang rusak" location (DAMAGED, not sellable). Like the IN_TRANSIT
   * location it is system-owned and no setup path creates it, so the first damaged return of the
   * branch creates it once, under a branch lock, with an audit entry. More than one is refused.
   */
  private async damagedLocation(trx: Trx, actor: ActorContext, branchId: string) {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-location:DAMAGED:${actor.companyId}:${branchId}`},0))`.execute(
      trx,
    );
    const rows = (
      await sql<{ id: string }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId}
        AND location_type='DAMAGED' AND branch_id=${branchId}::uuid AND active=true
        AND deleted_at IS NULL ORDER BY id`.execute(trx)
    ).rows;
    if (rows.length === 1) return rows[0]!.id;
    if (rows.length > 1)
      throw conflict('Lokasi barang rusak cabang ini lebih dari satu; hubungi admin.');
    const branch = (
      await sql<{ code: string; name: string }>`SELECT code,name FROM branches
        WHERE company_id=${actor.companyId} AND id=${branchId}::uuid`.execute(trx)
    ).rows[0]!;
    const id = randomUUID(),
      code = `RUSAK-${branch.code}`.slice(0, 48),
      name = `Barang rusak (retur) ${branch.name}`.slice(0, 160);
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,
        sellable,created_by)
      VALUES(${id},${actor.companyId},${branchId}::uuid,NULL,'DAMAGED',${code},${name},false,
        ${actor.userId})`.execute(trx);
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'stock_location.system_created',
      entityType: 'stock_location',
      entityId: id,
      requestId: actor.requestId,
      branchId,
      before: null,
      after: record({ location_type: 'DAMAGED', code, reason: 'RET-05' }),
    });
    return id;
  }
}
