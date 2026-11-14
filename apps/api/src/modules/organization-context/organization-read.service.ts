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

export type OrganizationKind = 'branch' | 'warehouse' | 'counter';
export const organizationPageSchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    search: z.string().trim().max(160).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    branch_id: z.string().uuid().optional(),
  })
  .strict();
type Filters = z.output<typeof organizationPageSchema>;
export interface OrganizationRecord {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version_no: number;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  default_warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  allow_sales_issue: boolean | null;
}
const tables = { branch: 'branches', warehouse: 'warehouses', counter: 'counters' } as const;
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    code: z.string().min(1).max(32),
    id: z.string().uuid(),
  })
  .strict();

// Same path matching and DENY precedence as AccessPolicyService.isContextAllowed.
// Fixed identifiers only; all company/scope/search/cursor values are parameters.
export function organizationScope(
  kind: OrganizationKind,
  company: string,
  scopes: EffectiveScope[],
): RawBuilder<boolean> {
  const path: Record<string, string> = { BRANCH: kind === 'branch' ? 'r.id' : 'r.branch_id' };
  if (kind !== 'branch') path.WAREHOUSE = kind === 'warehouse' ? 'r.id' : 'r.default_warehouse_id';
  if (kind === 'counter') path.COUNTER = 'r.id';
  const match = (scope: EffectiveScope) =>
    scope.scope_type === 'COMPANY'
      ? sql<boolean>`${scope.scope_id}::uuid=${company}::uuid`
      : path[scope.scope_type]
        ? sql<boolean>`${sql.ref(path[scope.scope_type]!)}=${scope.scope_id}::uuid`
        : sql<boolean>`false`;
  const allowed = scopes.filter((s) => s.effect === 'ALLOW').map(match);
  const denied = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allowed.length ? sql.join(allowed, sql` OR `) : sql`false`})
    AND NOT (${denied.length ? sql.join(denied, sql` OR `) : sql`false`})`;
}

@Injectable()
export class OrganizationReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}

  async read(actor: ActorContext, kind: OrganizationKind, filters: Filters, id?: string) {
    return this.db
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
        if (!(await this.access.hasPermission(actor, `admin.${kind}.read`, trx)))
          throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
        const scopes = await this.access.scopes(actor, trx);
        const binding = createHash('sha256')
          .update(
            JSON.stringify({
              actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
              kind,
              filters: [
                filters.search ?? '',
                filters.active ?? null,
                filters.branch_id ?? null,
                filters.page_size,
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
        const where: RawBuilder<boolean>[] = [
          sql<boolean>`r.company_id=${actor.companyId} AND r.deleted_at IS NULL`,
          organizationScope(kind, actor.companyId, scopes),
        ];
        if (id) where.push(sql<boolean>`r.id=${id}::uuid`);
        if (filters.active !== undefined) where.push(sql<boolean>`r.active=${filters.active}`);
        if (filters.branch_id)
          where.push(
            sql<boolean>`${sql.ref(kind === 'branch' ? 'r.id' : 'r.branch_id')}=${filters.branch_id}::uuid`,
          );
        if (filters.search) {
          const pattern = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
          where.push(sql<boolean>`(r.code ILIKE ${pattern} OR r.name ILIKE ${pattern})`);
        }
        if (cursor) where.push(sql<boolean>`(r.code,r.id)>(${cursor.code},${cursor.id}::uuid)`);
        const joins =
          kind === 'branch'
            ? sql``
            : sql`JOIN branches b ON b.id=r.branch_id AND b.company_id=r.company_id AND b.deleted_at IS NULL`;
        const warehouseJoin =
          kind === 'counter'
            ? sql`JOIN warehouses w ON w.id=r.default_warehouse_id AND w.branch_id=r.branch_id AND w.company_id=r.company_id AND w.deleted_at IS NULL`
            : sql``;
        const records =
          await sql<OrganizationRecord>`SELECT r.id,r.code,r.name,r.active,r.version_no,
        ${kind === 'branch' ? sql`NULL::uuid AS branch_id,NULL::text AS branch_code,NULL::text AS branch_name` : sql`r.branch_id,b.code AS branch_code,b.name AS branch_name`},
        ${kind === 'counter' ? sql`r.default_warehouse_id,w.code AS warehouse_code,w.name AS warehouse_name` : sql`NULL::uuid AS default_warehouse_id,NULL::text AS warehouse_code,NULL::text AS warehouse_name`},
        ${kind === 'warehouse' ? sql`r.allow_sales_issue` : sql`NULL::boolean AS allow_sales_issue`}
        FROM ${sql.table(tables[kind])} r ${joins} ${warehouseJoin}
        WHERE ${sql.join(where, sql` AND `)} ORDER BY r.code,r.id LIMIT ${id ? 1 : filters.page_size + 1}`.execute(
            trx,
          );
        if (id && !records.rows[0])
          throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Resource was not found');
        const items = records.rows.slice(0, id ? 1 : filters.page_size);
        const last = items.at(-1);
        return {
          items,
          next:
            !id && records.rows.length > filters.page_size && last
              ? Buffer.from(JSON.stringify({ binding, code: last.code, id: last.id })).toString(
                  'base64url',
                )
              : null,
          dataAsOf: session.rows[0].captured_at.toISOString(),
        };
      });
  }
}
