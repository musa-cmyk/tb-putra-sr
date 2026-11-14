import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../identity-access/access-policy.service.js';

export const deliveryStates = [
  'WAITING',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
  'PARTIAL_DELIVERED',
  'DELIVERED',
  'FAILED',
  'RETURNING',
  'RETURNED',
  'CLOSED',
  'CANCELLED',
] as const;
const day = z.string().date();
export const deliveryPageSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    search: z.string().trim().max(64).optional(),
    status: z.enum(deliveryStates).optional(),
    warehouse_id: z.string().uuid().optional(),
    scheduled_from: day.optional(),
    scheduled_to: day.optional(),
  })
  .strict()
  .refine((v) => !v.scheduled_from || !v.scheduled_to || v.scheduled_from <= v.scheduled_to, {
    path: ['scheduled_to'],
    message: 'End date must not precede start date',
  });
type Filters = z.output<typeof deliveryPageSchema>;
const decimal = z.string().regex(/^\d{1,15}\.\d{4}$/);
const summarySchema = z
  .object({
    id: z.string().uuid(),
    document_no: z.string(),
    version_no: z.number().int().positive(),
    status: z.enum(deliveryStates),
    branch_id: z.string().uuid(),
    source_warehouse_id: z.string().uuid(),
    warehouse_code: z.string(),
    warehouse_name: z.string(),
    sales_order_id: z.string().uuid(),
    scheduled_date: day.nullable(),
  })
  .strict();
const itemSchema = z
  .object({
    id: z.string().uuid(),
    line_no: z.number().int().positive(),
    sku_id: z.string().uuid(),
    sales_order_item_id: z.string().uuid(),
    planned_qty_base: decimal,
    dispatched_qty_base: decimal,
    delivered_qty_base: decimal,
    returned_qty_base: decimal,
  })
  .strict();
const assignmentSchema = z
  .object({
    id: z.string().uuid(),
    occurred_at: z.string().datetime(),
    driver_employee_id: z.string().uuid(),
    vehicle_reference: z.string().nullable(),
    unassigned_at: z.string().datetime().nullable(),
  })
  .strict();
const attemptSchema = z
  .object({
    id: z.string().uuid(),
    attempt_no: z.number().int().positive(),
    outcome: z.string(),
    dispatch_at: z.string().datetime().nullable(),
    arrived_at: z.string().datetime().nullable(),
    completed_at: z.string().datetime().nullable(),
    return_received_at: z.string().datetime().nullable(),
    has_pod: z.boolean(),
  })
  .strict();
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    document_no: z.string().max(64),
    id: z.string().uuid(),
  })
  .strict();
export type DeliverySummary = z.output<typeof summarySchema>;

// Same company/branch/warehouse path matching and DENY precedence as the access policy.
// Mobile assignment-only tasks are a separate contract; this is the scoped logistics read API.
export function deliveryScope(company: string, scopes: EffectiveScope[]): RawBuilder<boolean> {
  const match = (s: EffectiveScope) =>
    s.scope_type === 'COMPANY'
      ? sql<boolean>`${s.scope_id}::uuid=${company}::uuid`
      : s.scope_type === 'BRANCH'
        ? sql<boolean>`d.branch_id=${s.scope_id}::uuid`
        : s.scope_type === 'WAREHOUSE'
          ? sql<boolean>`d.source_warehouse_id=${s.scope_id}::uuid`
          : sql<boolean>`false`;
  const allow = scopes.filter((s) => s.effect === 'ALLOW').map(match);
  const deny = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allow.length ? sql.join(allow, sql` OR `) : sql`false`})
    AND NOT (${deny.length ? sql.join(deny, sql` OR `) : sql`false`})`;
}

const unavailable = () =>
  new AppError(503, 'DELIVERY_READ_UNAVAILABLE', 'Delivery view is unavailable');
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
const summary = (r: Record<string, unknown>) => summarySchema.parse(r);

@Injectable()
export class DeliveryReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}

  async read(actor: ActorContext, filters: Filters, id?: string) {
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          await sql`SET TRANSACTION READ ONLY`.execute(trx);
          const session = await sql<{ captured_at: Date }>`SELECT now() AS captured_at
          FROM user_sessions s JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
          JOIN companies c ON c.id=s.company_id
          WHERE s.id=${actor.sessionId} AND s.company_id=${actor.companyId} AND s.user_id=${actor.userId}
            AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE'
            AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
            AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true`.execute(
            trx,
          );
          if (!session.rows[0])
            throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
          if (!(await this.access.hasPermission(actor, 'delivery.order.read', trx)))
            throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
          const scopes = await this.access.scopes(actor, trx);
          // The canonical schema is specified but not installed by this source-only feature.
          // Missing schema must never be reported as a successful empty delivery list.
          const schema = await sql<{ ready: boolean }>`SELECT
          to_regclass('delivery_orders') IS NOT NULL AND to_regclass('delivery_order_items') IS NOT NULL
          AND to_regclass('delivery_assignments') IS NOT NULL AND to_regclass('delivery_attempts') IS NOT NULL
          AND to_regclass('proof_of_delivery') IS NOT NULL AS ready`.execute(trx);
          if (schema.rows[0]?.ready !== true) throw unavailable();
          const binding = createHash('sha256')
            .update(
              JSON.stringify({
                actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                filters: [
                  filters.limit,
                  filters.search ?? '',
                  filters.status ?? '',
                  filters.warehouse_id ?? '',
                  filters.scheduled_from ?? '',
                  filters.scheduled_to ?? '',
                ],
                scopes: scopes.map((s) => `${s.scope_type}:${s.scope_id}:${s.effect}`).sort(),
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
            sql<boolean>`d.company_id=${actor.companyId}`,
            deliveryScope(actor.companyId, scopes),
          ];
          if (id) where.push(sql<boolean>`d.id=${id}::uuid`);
          if (filters.status) where.push(sql<boolean>`d.status=${filters.status}`);
          if (filters.warehouse_id)
            where.push(sql<boolean>`d.source_warehouse_id=${filters.warehouse_id}::uuid`);
          if (filters.scheduled_from)
            where.push(sql<boolean>`d.scheduled_date>=${filters.scheduled_from}::date`);
          if (filters.scheduled_to)
            where.push(sql<boolean>`d.scheduled_date<=${filters.scheduled_to}::date`);
          if (filters.search)
            where.push(
              sql<boolean>`d.document_no ILIKE ${`%${filters.search.replace(/[\\%_]/g, '\\$&')}%`}`,
            );
          if (cursor)
            where.push(
              sql<boolean>`(d.document_no,d.id)>(${cursor.document_no},${cursor.id}::uuid)`,
            );
          const result = await sql<
            Record<string, unknown>
          >`SELECT d.id,d.document_no,d.version_no,d.status,
          d.branch_id,d.source_warehouse_id,w.code AS warehouse_code,w.name AS warehouse_name,
          d.sales_order_id,to_char(d.scheduled_date,'YYYY-MM-DD') AS scheduled_date
          FROM delivery_orders d JOIN warehouses w ON w.id=d.source_warehouse_id AND w.company_id=d.company_id
            AND w.branch_id=d.branch_id AND w.deleted_at IS NULL
          WHERE ${sql.join(where, sql` AND `)} ORDER BY d.document_no,d.id LIMIT ${id ? 1 : filters.limit + 1}`.execute(
            trx,
          );
          if (id && !result.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Delivery was not found');
          const items = result.rows.slice(0, id ? 1 : filters.limit).map(summary);
          const last = items.at(-1);
          let detail;
          if (id) {
            // Limits bound a single response, not a business rule. Never return a truncated detail.
            const lines = await sql<
              Record<string, unknown>
            >`SELECT id,line_no,sku_id,sales_order_item_id,
            planned_qty_base::text,dispatched_qty_base::text,delivered_qty_base::text,returned_qty_base::text
            FROM delivery_order_items WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid
            ORDER BY line_no,id LIMIT 1001`.execute(trx);
            const assignments = await sql<
              Record<string, unknown>
            >`SELECT id,occurred_at,driver_employee_id,
            vehicle_reference,unassigned_at FROM delivery_assignments
            WHERE company_id=${actor.companyId} AND delivery_order_id=${id}::uuid
            ORDER BY occurred_at,id LIMIT 1001`.execute(trx);
            const attempts = await sql<
              Record<string, unknown>
            >`SELECT a.id,a.attempt_no,a.outcome,a.dispatch_at,
            a.arrived_at,a.completed_at,a.return_received_at,EXISTS(SELECT 1 FROM proof_of_delivery p
              WHERE p.company_id=a.company_id AND p.delivery_attempt_id=a.id) AS has_pod
            FROM delivery_attempts a WHERE a.company_id=${actor.companyId} AND a.delivery_order_id=${id}::uuid
            ORDER BY a.attempt_no,a.id LIMIT 1001`.execute(trx);
            if ([lines, assignments, attempts].some((r) => r.rows.length > 1000))
              throw unavailable();
            if (assignments.rows.filter((r) => r.unassigned_at === null).length > 1)
              throw unavailable();
            detail = {
              ...items[0]!,
              items: lines.rows.map((r) => itemSchema.parse(r)),
              assignments: assignments.rows.map((r) =>
                assignmentSchema.parse({
                  ...r,
                  occurred_at: iso(r.occurred_at),
                  unassigned_at: iso(r.unassigned_at),
                }),
              ),
              attempts: attempts.rows.map((r) =>
                attemptSchema.parse({
                  ...r,
                  dispatch_at: iso(r.dispatch_at),
                  arrived_at: iso(r.arrived_at),
                  completed_at: iso(r.completed_at),
                  return_received_at: iso(r.return_received_at),
                }),
              ),
            };
          }
          return {
            items,
            detail,
            dataAsOf: session.rows[0].captured_at.toISOString(),
            next:
              !id && result.rows.length > filters.limit && last
                ? Buffer.from(
                    JSON.stringify({ binding, document_no: last.document_no, id: last.id }),
                  ).toString('base64url')
                : null,
          };
        });
    } catch (error) {
      if (
        error instanceof z.ZodError ||
        (error &&
          typeof error === 'object' &&
          'code' in error &&
          ['42P01', '42703'].includes(String(error.code)))
      )
        throw unavailable();
      throw error;
    }
  }
}
