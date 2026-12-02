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
import {
  InventoryPostingService,
  type TransferPostingPair,
} from '../inventory/inventory-posting.service.js';
import { lockTransferPostingOrganizations } from '../inventory/stock-transfer-organization-guard.js';

// DLV-05/06/07 (Lock API; workflow 03-E steps 04-06; BR-09.03/09.04): assign a driver, mark the
// surat jalan READY, then dispatch it. Dispatch is the moment stock leaves the warehouse: the
// planned quantities move from the source location to the company IN_TRANSIT location as
// zero-sum DELIVERY_DISPATCH pairs, the sale's reservation is consumed by those quantities, and
// attempt 1 is opened. Delivery/POD, failure and return-to-warehouse are later slices.

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const version = z.number().int().positive().max(2147483646);
export const deliveryAssignInput = z
  .object({
    expected_version: version,
    driver_employee_id: uuid,
    vehicle_reference: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(96))
      .nullish()
      .transform((v) => v ?? null),
  })
  .strict();
export const deliveryVersionInput = z.object({ expected_version: version }).strict();

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);

type Head = {
  id: string;
  branch_id: string;
  document_no: string;
  status: string;
  version_no: number;
  source_warehouse_id: string;
  sales_order_id: string;
};

@Injectable()
export class DeliveryDispatchService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(InventoryPostingService) readonly posting: InventoryPostingService,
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
          throw conflict('Surat jalan sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  /** Permission + branch/warehouse scope of the locked delivery order. */
  private async head(trx: Trx, actor: ActorContext, id: string, permission: string) {
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin pengiriman diperlukan.');
    const scopes = await this.access.scopes(actor, trx);
    const d = (
      await sql<Head>`SELECT id,branch_id,document_no,status,version_no,source_warehouse_id,sales_order_id
        FROM delivery_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid FOR UPDATE`.execute(
        trx,
      )
    ).rows[0];
    if (
      !d ||
      !this.access.isContextAllowed(scopes, actor.companyId, d.branch_id, d.source_warehouse_id)
    )
      throw new AppError(404, 'NOT_FOUND', 'Surat jalan tidak ditemukan.');
    return d;
  }

  private async claim(
    trx: Trx,
    actor: ActorContext,
    key: string,
    scope: string,
    request: Record<string, unknown>,
  ) {
    z.string().min(1).max(128).parse(key);
    return this.idempotency.claim(trx, {
      companyId: actor.companyId,
      actorId: actor.userId,
      scope,
      key,
      requestHash: this.idempotency.requestHash({ ...request, actor: actor.userId }),
    });
  }

  private async finish(
    trx: Trx,
    actor: ActorContext,
    claimId: string,
    d: Head,
    action: string,
    result: Record<string, unknown>,
    before: Record<string, unknown>,
  ) {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: 'delivery_order',
      entityId: d.id,
      requestId: actor.requestId,
      before: record(before),
      after: record(result),
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: 'delivery_order',
      aggregateId: d.id,
      eventType: action,
      requestId: actor.requestId,
      payload: record(result),
    });
    await this.idempotency.complete(trx, {
      id: claimId,
      actorId: actor.userId,
      responseCode: 200,
      responseJson: json(result),
      resourceType: 'delivery_order',
      resourceId: d.id,
    });
  }

  /**
   * The company's single system IN_TRANSIT location ("dalam perjalanan"). It is system-owned (the
   * stock-location API only manages WAREHOUSE rows) and no setup path created it, so the first
   * dispatch creates it once, under a company lock, with an audit entry. More than one is refused.
   */
  private async transitLocation(trx: Trx, actor: ActorContext): Promise<string> {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock-location:IN_TRANSIT:${actor.companyId}`},0))`.execute(
      trx,
    );
    const rows = (
      await sql<{ id: string }>`SELECT id FROM stock_locations WHERE company_id=${actor.companyId}
        AND location_type='IN_TRANSIT' AND active=true AND deleted_at IS NULL ORDER BY id`.execute(
        trx,
      )
    ).rows;
    if (rows.length === 1) return rows[0]!.id;
    if (rows.length > 1)
      throw conflict('Lokasi barang dalam perjalanan lebih dari satu; hubungi admin.');
    const id = randomUUID();
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,
        sellable,created_by)
      VALUES(${id},${actor.companyId},NULL,NULL,'IN_TRANSIT','DALAM-PERJALANAN',
        'Barang dalam perjalanan',false,${actor.userId})`.execute(trx);
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action: 'stock_location.system_created',
      entityType: 'stock_location',
      entityId: id,
      requestId: actor.requestId,
      before: null,
      after: record({ location_type: 'IN_TRANSIT', code: 'DALAM-PERJALANAN', reason: 'DLV-07' }),
    });
    return id;
  }

  /** DLV-05: assign (or reassign) the driver while the surat jalan has not left. */
  async assign(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryAssignInput.parse(raw);
    return this.transaction(async (trx) => {
      const d = await this.head(trx, actor, id, 'delivery.assign');
      const claim = await this.claim(trx, actor, key, 'delivery.assign', { id, input });
      if (claim.replay) return claim.responseJson;
      if (d.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Surat jalan sudah berubah; muat ulang.');
      if (!['WAITING', 'PREPARING', 'READY'].includes(d.status))
        throw conflict('Sopir hanya bisa ditugaskan sebelum barang berangkat.');
      const driver = (
        await sql<{ id: string; full_name: string }>`SELECT id,full_name FROM employees
          WHERE company_id=${actor.companyId} AND id=${input.driver_employee_id}::uuid AND active
            AND deleted_at IS NULL AND (branch_id IS NULL OR branch_id=${d.branch_id})`.execute(trx)
      ).rows[0];
      if (!driver)
        throw AppError.validation(
          'driver_employee_id',
          'DRIVER_UNAVAILABLE',
          'Sopir harus karyawan aktif cabang ini.',
        );
      const previous = (
        await sql<{ id: string; driver_employee_id: string }>`SELECT id,driver_employee_id
          FROM delivery_assignments WHERE company_id=${actor.companyId}
            AND delivery_order_id=${id}::uuid AND unassigned_at IS NULL FOR UPDATE`.execute(trx)
      ).rows[0];
      const now = new Date();
      if (previous)
        await sql`UPDATE delivery_assignments SET unassigned_at=${now}
          WHERE company_id=${actor.companyId} AND id=${previous.id}::uuid`.execute(trx);
      const assignmentId = randomUUID();
      await sql`INSERT INTO delivery_assignments(id,company_id,occurred_at,delivery_order_id,
          driver_employee_id,vehicle_reference,assigned_by)
        VALUES(${assignmentId},${actor.companyId},${now},${id}::uuid,${driver.id}::uuid,
          ${input.vehicle_reference},${actor.userId})`.execute(trx);
      const result = {
        id,
        document_no: d.document_no,
        status: d.status,
        version_no: d.version_no,
        assignment_id: assignmentId,
        driver_employee_id: driver.id,
        driver_name: driver.full_name,
        vehicle_reference: input.vehicle_reference,
        reassigned: Boolean(previous),
      };
      await this.finish(trx, actor, claim.id, d, 'delivery.assigned', result, {
        assignment_id: previous?.id ?? null,
        driver_employee_id: previous?.driver_employee_id ?? null,
      });
      return result;
    });
  }

  /** DLV-06: the warehouse has picked and packed the planned quantities. */
  async ready(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryVersionInput.parse(raw);
    return this.transaction(async (trx) => {
      const d = await this.head(trx, actor, id, 'delivery.prepare');
      const claim = await this.claim(trx, actor, key, 'delivery.prepare', { id, input });
      if (claim.replay) return claim.responseJson;
      if (d.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Surat jalan sudah berubah; muat ulang.');
      if (!['WAITING', 'PREPARING'].includes(d.status))
        throw conflict('Hanya surat jalan menunggu yang bisa ditandai siap.');
      const at = new Date();
      await sql`INSERT INTO delivery_order_ready_marks(id,company_id,delivery_order_id,
          order_version_before,order_version_after,actor_id,ready_at)
        VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${d.version_no},${d.version_no + 1},
          ${actor.userId},${at})`.execute(trx);
      await sql`UPDATE delivery_orders SET status='READY',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      const result = {
        id,
        document_no: d.document_no,
        status: 'READY',
        version_no: d.version_no + 1,
        ready_at: at.toISOString(),
      };
      await this.finish(trx, actor, claim.id, d, 'delivery.ready', result, {
        status: d.status,
        version_no: d.version_no,
      });
      return result;
    });
  }

  /** DLV-07: hand over to the driver; stock moves to IN_TRANSIT and the reservation is used. */
  async dispatch(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = deliveryVersionInput.parse(raw);
    return this.transaction(async (trx) => {
      const d = await this.head(trx, actor, id, 'delivery.dispatch');
      const claim = await this.claim(trx, actor, key, 'delivery.dispatch', { id, input });
      if (claim.replay) return claim.responseJson;
      if (d.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Surat jalan sudah berubah; muat ulang.');
      if (d.status !== 'READY')
        throw conflict('Surat jalan harus ditandai siap sebelum berangkat.');
      const assignment = (
        await sql<{ id: string; driver_name: string }>`SELECT a.id,e.full_name AS driver_name
          FROM delivery_assignments a JOIN employees e ON e.company_id=a.company_id AND e.id=a.driver_employee_id
          WHERE a.company_id=${actor.companyId} AND a.delivery_order_id=${id}::uuid
            AND a.unassigned_at IS NULL FOR UPDATE OF a`.execute(trx)
      ).rows[0];
      if (!assignment) throw conflict('Tugaskan sopir sebelum barang berangkat.');
      const lines = (
        await sql<{
          id: string;
          line_no: number;
          sku_id: string;
          qty: string;
          stock_location_id: string;
          reservation_id: string | null;
          enough: boolean | null;
        }>`SELECT x.id,x.line_no,x.sku_id,x.planned_qty_base::text AS qty,l.stock_location_id,
            r.id AS reservation_id,
            (r.quantity_reserved_base-r.quantity_consumed_base)>=x.planned_qty_base AS enough
          FROM delivery_order_items x
          JOIN sales_order_items l ON l.company_id=x.company_id AND l.id=x.sales_order_item_id
          LEFT JOIN stock_reservations r ON r.company_id=x.company_id AND r.sales_order_item_id=l.id
            AND r.status IN('ACTIVE','PARTIAL')
          WHERE x.company_id=${actor.companyId} AND x.delivery_order_id=${id}::uuid
          ORDER BY x.line_no FOR UPDATE OF x`.execute(trx)
      ).rows;
      if (!lines.length || lines.some((l) => !l.reservation_id || !l.enough))
        throw conflict('Stok yang ditahan untuk penjualan ini tidak cukup untuk surat jalan.');
      const transit = await this.transitLocation(trx, actor);
      const dispatchId = randomUUID(),
        attemptId = randomUUID(),
        at = new Date(),
        occurred = at.toISOString();
      const base = async (skuId: string) => {
        const r = (
          await sql<{ id: string }>`SELECT unit.id FROM product_skus sku JOIN sku_units unit
            ON unit.company_id=sku.company_id AND unit.sku_id=sku.id AND unit.unit_id=sku.base_unit_id
            AND unit.conversion_to_base=1 AND unit.active=true AND unit.deleted_at IS NULL
            AND unit.effective_from<=now() AND (unit.effective_to IS NULL OR unit.effective_to>now())
            WHERE sku.company_id=${actor.companyId} AND sku.id=${skuId}::uuid`.execute(trx)
        ).rows[0];
        if (!r) throw conflict('Satuan dasar barang tidak tersedia.');
        return r.id;
      };
      const pairs: TransferPostingPair[] = [];
      const itemIds = lines.map(() => randomUUID());
      for (const [index, line] of lines.entries()) {
        const unit = await base(line.sku_id);
        const common = {
          posting_type: 'DELIVERY_DISPATCH' as const,
          sku_id: line.sku_id,
          sku_unit_id: unit,
          quantity: line.qty,
          occurred_at: occurred,
          reference_type: 'DELIVERY_DISPATCH',
          reference_id: dispatchId,
          reference_line_id: itemIds[index]!,
        };
        pairs.push({
          outbound: {
            ...common,
            movement_type: 'TRANSFER_OUT',
            stock_location_id: line.stock_location_id,
          },
          inbound: { ...common, movement_type: 'TRANSFER_IN', stock_location_id: transit },
        });
      }
      await lockTransferPostingOrganizations(
        trx,
        actor.companyId,
        {
          company_id: actor.companyId,
          source_branch_id: d.branch_id,
          source_warehouse_id: d.source_warehouse_id,
          destination_branch_id: d.branch_id,
          destination_warehouse_id: d.source_warehouse_id,
        },
        pairs.flatMap((p) => [p.outbound, p.inbound]),
      );
      const posted = await this.posting.postTransferPairsWithinTransaction(
        trx,
        actor,
        `delivery-dispatch:${dispatchId}`,
        pairs,
      );
      await sql`INSERT INTO delivery_order_dispatches(id,company_id,delivery_order_id,assignment_id,
          attempt_id,inventory_posting_id,order_version_before,order_version_after,actor_id,dispatched_at)
        VALUES(${dispatchId},${actor.companyId},${id}::uuid,${assignment.id}::uuid,${attemptId},
          ${posted.posting_id},${d.version_no},${d.version_no + 1},${actor.userId},${at})`.execute(
        trx,
      );
      for (const [index, line] of lines.entries()) {
        await sql`INSERT INTO delivery_order_dispatch_items(id,company_id,delivery_order_dispatch_id,
            delivery_order_item_id,stock_reservation_id,quantity_base,source_ledger_id,transit_ledger_id)
          VALUES(${itemIds[index]!},${actor.companyId},${dispatchId},${line.id}::uuid,
            ${line.reservation_id}::uuid,${line.qty}::numeric(19,4),${posted.lines[index * 2]!.ledger_id},
            ${posted.lines[index * 2 + 1]!.ledger_id})`.execute(trx);
        await sql`UPDATE stock_reservations SET
            quantity_consumed_base=quantity_consumed_base+${line.qty}::numeric(19,4),
            status=CASE WHEN quantity_consumed_base+${line.qty}::numeric(19,4)=quantity_reserved_base
              THEN 'CONSUMED' ELSE 'PARTIAL' END,
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${line.reservation_id}::uuid`.execute(trx);
        await sql`UPDATE stock_balances SET reserved_qty=reserved_qty-${line.qty}::numeric(19,4),
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND sku_id=${line.sku_id}::uuid
            AND stock_location_id=${line.stock_location_id}::uuid`.execute(trx);
        await sql`UPDATE delivery_order_items SET dispatched_qty_base=planned_qty_base
          WHERE company_id=${actor.companyId} AND id=${line.id}::uuid`.execute(trx);
      }
      await sql`INSERT INTO delivery_attempts(id,company_id,occurred_at,delivery_order_id,attempt_no,
          dispatch_at,outcome)
        VALUES(${attemptId},${actor.companyId},${at},${id}::uuid,1,${at},'IN_PROGRESS')`.execute(
        trx,
      );
      await sql`UPDATE delivery_orders SET status='OUT_FOR_DELIVERY',version_no=version_no+1,
          updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx);
      const result = {
        id,
        document_no: d.document_no,
        status: 'OUT_FOR_DELIVERY',
        version_no: d.version_no + 1,
        dispatch_id: dispatchId,
        attempt_id: attemptId,
        inventory_posting_id: posted.posting_id,
        driver_name: assignment.driver_name,
        dispatched_at: occurred,
        lines: lines.map((l) => ({ line_no: l.line_no, qty_base: l.qty })),
      };
      await this.finish(trx, actor, claim.id, d, 'delivery.dispatched', result, {
        status: d.status,
        version_no: d.version_no,
      });
      return result;
    });
  }
}
