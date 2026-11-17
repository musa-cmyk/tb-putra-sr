import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService, type IdempotencyClaim } from '../idempotency/idempotency.service.js';

// LOC-01 (Owner decision 2026-11-17, DEMO-B5): warehouse stock locations ("rak") are managed
// through the locked master pattern of 05-api §5 (`admin.stock_location`): list/detail, create,
// PATCH name/sellable with If-Match, explicit deactivate. Only WAREHOUSE locations; the virtual
// IN_TRANSIT/QUARANTINE/... rows stay system-owned. Rows are visible and writable only inside the
// actor's company/branch/warehouse scope (DENY wins).

const text = (max: number) =>
  z
    .string()
    .refine((v) => !v.includes('\0'), 'Invalid text character')
    .transform((v) => v.normalize('NFC').trim())
    .pipe(z.string().min(1).max(max));
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const code = z
  .string()
  .transform((v) => v.normalize('NFC').trim().toUpperCase())
  .pipe(
    z
      .string()
      .regex(
        /^[A-Z0-9][A-Z0-9._-]{0,47}$/,
        'Use letters, digits, dot, dash or underscore (max 48)',
      ),
  );

export const stockLocationCreateSchema = z
  .object({
    warehouse_id: uuid,
    code,
    name: text(160),
    sellable: z.boolean().default(true),
  })
  .strict();
export const stockLocationUpdateSchema = z
  .object({
    name: text(160),
    sellable: z.boolean(),
    expected_version: z.number().int().positive().max(2147483646).optional(),
  })
  .strict();
export const stockLocationDeactivateSchema = z
  .object({ expected_version: z.number().int().positive().max(2147483646).optional() })
  .strict();
export const stockLocationPageSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(2048).optional(),
    warehouse_id: uuid.optional(),
    branch_id: uuid.optional(),
    search: z.string().trim().max(160).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

const recordSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    location_type: z.literal('WAREHOUSE'),
    sellable: z.boolean(),
    active: z.boolean(),
    branch_id: z.string().uuid(),
    branch_code: z.string(),
    branch_name: z.string(),
    warehouse_id: z.string().uuid(),
    warehouse_code: z.string(),
    warehouse_name: z.string(),
    version_no: z.number().int().positive(),
  })
  .strict();
const receiptSchema = z
  .object({
    id: z.string().uuid(),
    code: z.string(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict();
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    warehouse_code: z.string().max(48),
    code: z.string().max(48),
    id: z.string().uuid(),
  })
  .strict();

export type StockLocationRecord = z.output<typeof recordSchema>;
export type StockLocationReceipt = z.output<typeof receiptSchema>;
type Trx = Transaction<DatabaseSchema>;

/** Row-level scope of a warehouse location: company, its branch or its warehouse; DENY wins. */
export function stockLocationScope(
  companyId: string,
  scopes: EffectiveScope[],
): RawBuilder<boolean> {
  const match = (s: EffectiveScope) =>
    s.scope_type === 'COMPANY'
      ? sql<boolean>`${s.scope_id}::uuid=${companyId}::uuid`
      : s.scope_type === 'BRANCH'
        ? sql<boolean>`l.branch_id=${s.scope_id}::uuid`
        : s.scope_type === 'WAREHOUSE'
          ? sql<boolean>`l.warehouse_id=${s.scope_id}::uuid`
          : sql<boolean>`false`;
  const allow = scopes.filter((s) => s.effect === 'ALLOW').map(match),
    deny = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allow.length ? sql.join(allow, sql` OR `) : sql`false`}) AND NOT (${deny.length ? sql.join(deny, sql` OR `) : sql`false`})`;
}

const SELECT = sql`SELECT l.id,l.code,l.name,l.location_type,l.sellable,l.active,l.branch_id,
  b.code AS branch_code,b.name AS branch_name,l.warehouse_id,w.code AS warehouse_code,
  w.name AS warehouse_name,l.version_no
  FROM stock_locations l
  JOIN branches b ON b.company_id=l.company_id AND b.id=l.branch_id
  JOIN warehouses w ON w.company_id=l.company_id AND w.id=l.warehouse_id`;

@Injectable()
export class StockLocationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private async authority(trx: Trx, actor: ActorContext, permission: string, lock: boolean) {
    const session = await sql<{
      captured_at: Date;
    }>`SELECT now() AS captured_at FROM user_sessions s
      JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id JOIN companies c ON c.id=s.company_id
      WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
        AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
        AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true
      ${lock ? sql`FOR UPDATE OF s,u` : sql``}`.execute(trx);
    if (!session.rows[0]) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
    return {
      scopes: await this.access.scopes(actor, trx),
      captured: session.rows[0].captured_at.toISOString(),
    };
  }

  private async approvalConfigured(trx: Trx, actor: ActorContext, action: string, branch: string) {
    const policies = await sql<{ id: string }>`SELECT p.id FROM approval_policies p
      WHERE p.company_id=${actor.companyId} AND p.action_code=${action} AND p.active=true AND p.deleted_at IS NULL
        AND p.effective_from<=now() AND (p.effective_to IS NULL OR p.effective_to>now())
        AND ((p.scope_type='COMPANY' AND (p.scope_id IS NULL OR p.scope_id=${actor.companyId}::uuid))
          OR (p.scope_type='BRANCH' AND p.scope_id=${branch}::uuid)) FOR SHARE`.execute(trx);
    if (policies.rows.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Configured approval is required',
        false,
        [
          {
            field: 'code',
            code: 'APPROVAL_REQUIRED',
            message: 'Use the configured approval workflow',
          },
        ],
        'APPROVAL_REQUIRED',
      );
  }

  async read(actor: ActorContext, filters: z.output<typeof stockLocationPageSchema>, id?: string) {
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        const authority = await this.authority(trx, actor, 'admin.stock_location.read', false);
        const binding = createHash('sha256')
          .update(
            JSON.stringify({
              actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
              filters: [
                filters.limit,
                filters.warehouse_id ?? null,
                filters.branch_id ?? null,
                filters.search ?? '',
                filters.active ?? null,
              ],
              scopes: authority.scopes
                .map((s) => `${s.scope_type}:${s.scope_id}:${s.effect}`)
                .sort(),
            }),
          )
          .digest('hex');
        let cursor: z.output<typeof cursorSchema> | undefined;
        if (filters.cursor) {
          try {
            cursor = cursorSchema.parse(
              JSON.parse(Buffer.from(filters.cursor, 'base64url').toString('utf8')),
            );
          } catch {
            throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
          }
          if (cursor.binding !== binding)
            throw AppError.validation(
              'cursor',
              'INVALID_CURSOR',
              'Refresh after context or filter changes',
            );
        }
        const where = [
          sql<boolean>`l.company_id=${actor.companyId} AND l.deleted_at IS NULL AND l.location_type='WAREHOUSE'`,
          stockLocationScope(actor.companyId, authority.scopes),
        ];
        if (id) where.push(sql<boolean>`l.id=${id}::uuid`);
        if (filters.warehouse_id)
          where.push(sql<boolean>`l.warehouse_id=${filters.warehouse_id}::uuid`);
        if (filters.branch_id) where.push(sql<boolean>`l.branch_id=${filters.branch_id}::uuid`);
        if (filters.active !== undefined) where.push(sql<boolean>`l.active=${filters.active}`);
        if (filters.search) {
          const p = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
          where.push(sql<boolean>`(l.code ILIKE ${p} OR l.name ILIKE ${p})`);
        }
        if (cursor)
          where.push(
            sql<boolean>`(w.code,l.code,l.id)>(${cursor.warehouse_code},${cursor.code},${cursor.id}::uuid)`,
          );
        const rows = await sql<StockLocationRecord>`${SELECT}
          WHERE ${sql.join(where, sql` AND `)} ORDER BY w.code,l.code,l.id
          LIMIT ${id ? 1 : filters.limit + 1}`.execute(trx);
        if (id && !rows.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Stock location was not found');
        const parsed = z.array(recordSchema).safeParse(rows.rows.slice(0, id ? 1 : filters.limit));
        if (!parsed.success)
          throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Stock location view is unavailable');
        const items = parsed.data;
        const last = items.at(-1);
        return {
          items,
          dataAsOf: authority.captured,
          next:
            !id && rows.rows.length > filters.limit && last
              ? Buffer.from(
                  JSON.stringify({
                    binding,
                    warehouse_code: last.warehouse_code,
                    code: last.code,
                    id: last.id,
                  }),
                ).toString('base64url')
              : null,
        };
      });
  }

  async create(actor: ActorContext, key: string, body: unknown): Promise<StockLocationReceipt> {
    z.string().min(1).max(128).parse(key);
    const input = stockLocationCreateSchema.parse(body);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const { scopes } = await this.authority(trx, actor, 'admin.stock_location.create', true);
        const claim = await this.idempotency.claim(trx, {
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'admin.stock_location.create',
          key,
          requestHash: this.idempotency.requestHash({ actor: actor.userId, input }),
        });
        if (claim.replay) {
          const receipt = receiptSchema.safeParse(claim.responseJson);
          if (
            !receipt.success ||
            claim.resourceType !== 'stock_location' ||
            claim.resourceId !== receipt.data.id
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Stored command receipt is unavailable',
            );
          const visible = await sql<{ id: string }>`SELECT l.id FROM stock_locations l
            WHERE l.company_id=${actor.companyId} AND l.id=${receipt.data.id}::uuid AND l.deleted_at IS NULL
              AND ${stockLocationScope(actor.companyId, scopes)} FOR SHARE OF l`.execute(trx);
          if (!visible.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Stock location was not found');
          return receipt.data;
        }
        const warehouse = (
          await sql<{ id: string; branch_id: string; active: boolean }>`SELECT w.id,w.branch_id,
              (w.active AND w.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL) AS active
            FROM warehouses w JOIN branches b ON b.company_id=w.company_id AND b.id=w.branch_id
            WHERE w.company_id=${actor.companyId} AND w.id=${input.warehouse_id}::uuid
            FOR SHARE OF w,b`.execute(trx)
        ).rows[0];
        // Out-of-scope and missing warehouses look the same to the caller.
        if (
          !warehouse ||
          !this.access.isContextAllowed(scopes, actor.companyId, warehouse.branch_id, warehouse.id)
        )
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Warehouse was not found');
        if (!warehouse.active)
          throw new AppError(409, 'STATE_CONFLICT', 'Warehouse is not active', false, [
            { field: 'warehouse_id', code: 'INACTIVE', message: 'Choose an active warehouse' },
          ]);
        await this.approvalConfigured(
          trx,
          actor,
          'admin.stock_location.create',
          warehouse.branch_id,
        );
        const id = randomUUID();
        const created = (
          await sql<StockLocationReceipt>`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,
              location_type,code,name,sellable,active,created_by,updated_by)
            VALUES(${id},${actor.companyId},${warehouse.branch_id},${warehouse.id},'WAREHOUSE',${input.code},
              ${input.name},${input.sellable},true,${actor.userId},${actor.userId})
            RETURNING id,code,active,version_no`.execute(trx)
        ).rows[0];
        const parsed = receiptSchema.safeParse(created);
        if (!parsed.success)
          throw new AppError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Stock location receipt is unavailable',
          );
        const result = parsed.data;
        const after = {
          id,
          code: input.code,
          name: input.name,
          sellable: input.sellable,
          warehouse_id: warehouse.id,
          version_no: result.version_no,
        };
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action: 'admin.stock_location.created',
          entityType: 'stock_location',
          entityId: id,
          requestId: actor.requestId,
          branchId: warehouse.branch_id,
          before: null,
          after,
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: 'stock_location',
          aggregateId: id,
          eventType: 'admin.stock_location.created',
          requestId: actor.requestId,
          payload: { resource_id: id, version_no: result.version_no, warehouse_id: warehouse.id },
        });
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 201,
          responseJson: result,
          resourceType: 'stock_location',
          resourceId: id,
        });
        return result;
      });
    } catch (error) {
      throw this.uniqueCode(error);
    }
  }

  private uniqueCode(error: unknown): unknown {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      error.constraint === 'stock_locations_code_uq'
    )
      return new AppError(409, 'CONFLICT', 'Location code is unavailable', false, [
        { field: 'code', code: 'NOT_AVAILABLE', message: 'Choose another code' },
      ]);
    return error;
  }

  /** Locks one visible WAREHOUSE location; 404 for missing or out-of-scope rows. */
  private async locked(trx: Trx, actor: ActorContext, scopes: EffectiveScope[], id: string) {
    const row = (
      await sql<{
        id: string;
        code: string;
        name: string;
        sellable: boolean;
        active: boolean;
        branch_id: string;
        warehouse_id: string;
        version_no: number;
      }>`SELECT l.id,l.code,l.name,l.sellable,l.active,l.branch_id,l.warehouse_id,l.version_no
        FROM stock_locations l
        WHERE l.company_id=${actor.companyId} AND l.id=${id}::uuid AND l.deleted_at IS NULL
          AND l.location_type='WAREHOUSE' AND ${stockLocationScope(actor.companyId, scopes)}
        FOR UPDATE OF l`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Stock location was not found');
    return row;
  }

  private replayed(claim: IdempotencyClaim, id: string, expected: number) {
    const receipt = receiptSchema.safeParse(claim.responseJson);
    if (
      !receipt.success ||
      claim.resourceType !== 'stock_location' ||
      claim.resourceId !== id ||
      receipt.data.id !== id ||
      receipt.data.version_no !== expected + 1
    )
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Stored command receipt is unavailable');
    return receipt.data;
  }

  async update(
    actor: ActorContext,
    rawId: string,
    key: string,
    expected: number,
    body: unknown,
  ): Promise<StockLocationReceipt> {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483646).parse(expected);
    const input = stockLocationUpdateSchema.parse(body);
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    return this.db.transaction().execute(async (trx) => {
      const { scopes } = await this.authority(trx, actor, 'admin.stock_location.update', true);
      const current = await this.locked(trx, actor, scopes, id);
      const change = { name: input.name, sellable: input.sellable };
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'admin.stock_location.update',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, id, expected, change }),
      });
      if (claim.replay) return this.replayed(claim, id, expected);
      if (current.version_no !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      if (!current.active) throw new AppError(409, 'STATE_CONFLICT', 'Stock location is inactive');
      await this.approvalConfigured(trx, actor, 'admin.stock_location.update', current.branch_id);
      const changed = (Object.keys(change) as (keyof typeof change)[]).filter(
        (field) => change[field] !== current[field],
      );
      const updated = (
        await sql<StockLocationReceipt>`UPDATE stock_locations SET name=${input.name},sellable=${input.sellable},
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${expected}
          RETURNING id,code,active,version_no`.execute(trx)
      ).rows[0];
      const parsed = receiptSchema.safeParse(updated);
      if (!parsed.success || parsed.data.version_no !== expected + 1)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      const result = parsed.data;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'admin.stock_location.updated',
        entityType: 'stock_location',
        entityId: id,
        requestId: actor.requestId,
        branchId: current.branch_id,
        before: {
          name: current.name,
          sellable: current.sellable,
          warehouse_id: current.warehouse_id,
          version_no: current.version_no,
        },
        after: { ...change, version_no: result.version_no, changed_fields: changed },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'stock_location',
        aggregateId: id,
        eventType: 'admin.stock_location.updated',
        requestId: actor.requestId,
        payload: { resource_id: id, version_no: result.version_no, changed_fields: changed },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: result,
        resourceType: 'stock_location',
        resourceId: id,
      });
      return result;
    });
  }

  async deactivate(
    actor: ActorContext,
    rawId: string,
    key: string,
    expected: number,
    body: unknown,
  ): Promise<StockLocationReceipt> {
    const id = uuid.parse(rawId);
    z.string().min(1).max(128).parse(key);
    z.number().int().positive().max(2147483646).parse(expected);
    const input = stockLocationDeactivateSchema.parse(body ?? {});
    if (input.expected_version !== undefined && input.expected_version !== expected)
      throw AppError.validation(
        'expected_version',
        'VERSION_MISMATCH',
        'Header and body versions must match',
      );
    return this.db.transaction().execute(async (trx) => {
      const { scopes } = await this.authority(trx, actor, 'admin.stock_location.deactivate', true);
      const current = await this.locked(trx, actor, scopes, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'admin.stock_location.deactivate',
        key,
        requestHash: this.idempotency.requestHash({ actor: actor.userId, id, expected }),
      });
      if (claim.replay) return this.replayed(claim, id, expected);
      if (current.version_no !== expected)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      if (!current.active)
        throw new AppError(409, 'STATE_CONFLICT', 'Stock location is already inactive');
      await this.approvalConfigured(
        trx,
        actor,
        'admin.stock_location.deactivate',
        current.branch_id,
      );
      const blockers = await this.blockers(trx, actor.companyId, id);
      if (blockers.length)
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Stock location is still in use',
          false,
          blockers.map((reason) => ({ field: 'id', code: reason, message: reason })),
          'LOCATION_IN_USE',
        );
      const updated = (
        await sql<StockLocationReceipt>`UPDATE stock_locations SET active=false,
            version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${expected} AND active
          RETURNING id,code,active,version_no`.execute(trx)
      ).rows[0];
      const parsed = receiptSchema.safeParse(updated);
      if (!parsed.success || parsed.data.version_no !== expected + 1)
        throw new AppError(409, 'VERSION_CONFLICT', 'Current resource version is required');
      const result = parsed.data;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'admin.stock_location.deactivated',
        entityType: 'stock_location',
        entityId: id,
        requestId: actor.requestId,
        branchId: current.branch_id,
        before: {
          active: true,
          warehouse_id: current.warehouse_id,
          version_no: current.version_no,
        },
        after: { active: false, version_no: result.version_no },
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'stock_location',
        aggregateId: id,
        eventType: 'admin.stock_location.deactivated',
        requestId: actor.requestId,
        payload: { resource_id: id, version_no: result.version_no },
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: result,
        resourceType: 'stock_location',
        resourceId: id,
      });
      return result;
    });
  }

  /** Stock, reservations or open documents that still need this location. */
  private async blockers(trx: Trx, company: string, id: string): Promise<string[]> {
    const row = (
      await sql<{
        stock: boolean;
        reservation: boolean;
        adjustment: boolean;
        opname: boolean;
        sales: boolean;
        receipt: boolean;
      }>`SELECT
        EXISTS(SELECT 1 FROM stock_balances b WHERE b.company_id=${company} AND b.stock_location_id=${id}::uuid
          AND (b.qty_balance<>0 OR b.reserved_qty<>0)) AS stock,
        EXISTS(SELECT 1 FROM stock_reservations r WHERE r.company_id=${company} AND r.stock_location_id=${id}::uuid
          AND r.status IN ('ACTIVE','PARTIAL')) AS reservation,
        EXISTS(SELECT 1 FROM stock_adjustment_items i JOIN stock_adjustments a ON a.company_id=i.company_id
            AND a.id=i.stock_adjustment_id
          WHERE i.company_id=${company} AND i.stock_location_id=${id}::uuid
            AND a.status NOT IN ('POSTED','CANCELLED')) AS adjustment,
        EXISTS(SELECT 1 FROM stock_opname_items i JOIN stock_opnames o ON o.company_id=i.company_id
            AND o.id=i.stock_opname_id
          WHERE i.company_id=${company} AND i.stock_location_id=${id}::uuid
            AND o.status NOT IN ('COMPLETED','POSTED','CANCELLED')) AS opname,
        EXISTS(SELECT 1 FROM sales_order_items i JOIN sales_orders s ON s.company_id=i.company_id
            AND s.id=i.sales_order_id
          WHERE i.company_id=${company} AND i.stock_location_id=${id}::uuid
            AND s.status NOT IN ('POSTED','LOCKED','CANCELLED','VOID')) AS sales,
        EXISTS(SELECT 1 FROM goods_receipt_items i JOIN goods_receipts g ON g.company_id=i.company_id
            AND g.id=i.goods_receipt_id
          WHERE i.company_id=${company} AND i.stock_location_id=${id}::uuid
            AND g.status NOT IN ('POSTED','CANCELLED')) AS receipt`.execute(trx)
    ).rows[0]!;
    const labels: Record<keyof typeof row, string> = {
      stock: 'HAS_STOCK',
      reservation: 'HAS_RESERVATION',
      adjustment: 'OPEN_ADJUSTMENT',
      opname: 'OPEN_OPNAME',
      sales: 'OPEN_SALES_ORDER',
      receipt: 'OPEN_GOODS_RECEIPT',
    };
    return (Object.keys(labels) as (keyof typeof row)[])
      .filter((k) => row[k])
      .map((k) => labels[k]);
  }
}
