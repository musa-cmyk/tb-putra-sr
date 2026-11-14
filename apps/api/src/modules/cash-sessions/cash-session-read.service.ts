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

export const cashSessionStatus = z.enum([
  'OPEN',
  'CLOSING',
  'PENDING_APPROVAL',
  'CLOSED',
  'REOPENED',
]);
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const money = z.string().regex(/^-?(0|[1-9]\d{0,16})\.\d{2}$/);
export const cashSessionQuery = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    branch_id: uuid.optional(),
    counter_id: uuid.optional(),
    cashier_id: uuid.optional(),
    status: cashSessionStatus.optional(),
  })
  .strict();
const header = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    document_no: z.string().min(1).max(64),
    status: cashSessionStatus,
    version_no: z.number().int().positive(),
    opened_at: z.string().datetime(),
    opening_amount: money.refine((v) => !v.startsWith('-')),
    expected_amount_cache: money,
    actual_amount_cache: money.nullable(),
    variance_amount_cache: money.nullable(),
    closed_at: z.string().datetime().nullable(),
    closed_by: uuid.nullable(),
    reopen_count: z.number().int().nonnegative(),
  })
  .strict();
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    document_no: z.string().min(1).max(64),
    id: uuid,
  })
  .strict();
export type CashSessionHeader = z.output<typeof header>;
export { header as cashSessionHeaderSchema };

// Cash is owned by branch/counter, never inferred from a warehouse or a customer balance.
export function cashSessionScope(company: string, scopes: EffectiveScope[]): RawBuilder<boolean> {
  const match = (s: EffectiveScope) =>
    s.scope_type === 'COMPANY'
      ? sql<boolean>`${s.scope_id}::uuid=${company}::uuid`
      : s.scope_type === 'BRANCH'
        ? sql<boolean>`s.branch_id=${s.scope_id}::uuid`
        : s.scope_type === 'COUNTER'
          ? sql<boolean>`s.counter_id=${s.scope_id}::uuid`
          : sql<boolean>`false`;
  const allow = scopes.filter((s) => s.effect === 'ALLOW').map(match);
  const deny = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allow.length ? sql.join(allow, sql` OR `) : sql`false`})
    AND NOT (${deny.length ? sql.join(deny, sql` OR `) : sql`false`})`;
}
@Injectable()
export class CashSessionReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}
  async read(actor: ActorContext, rawQuery: unknown, rawId?: string) {
    const filters = cashSessionQuery.parse(rawQuery);
    const id = rawId === undefined ? undefined : uuid.parse(rawId);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          await sql`SET TRANSACTION READ ONLY`.execute(trx);
          const identity = await sql<{ captured_at: Date }>`SELECT now() AS captured_at
          FROM user_sessions session JOIN users u ON u.company_id=session.company_id AND u.id=session.user_id
          JOIN companies company ON company.id=session.company_id
          WHERE session.company_id=${actor.companyId} AND session.id=${actor.sessionId}
            AND session.user_id=${actor.userId} AND session.security_epoch=${actor.securityEpoch}
            AND session.status='ACTIVE' AND session.revoked_at IS NULL
            AND session.idle_expires_at>now() AND session.absolute_expires_at>now()
            AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND company.active`.execute(
            trx,
          );
          if (!identity.rows[0])
            throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
          if (!(await this.access.hasPermission(actor, 'cash.session.read', trx)))
            throw new AppError(403, 'FORBIDDEN', 'Cash session read permission is required');
          const scopes = await this.access.scopes(actor, trx);
          const binding = createHash('sha256')
            .update(
              JSON.stringify({
                actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                filters: [
                  filters.page_size,
                  filters.branch_id ?? null,
                  filters.counter_id ?? null,
                  filters.cashier_id ?? null,
                  filters.status ?? null,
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
            sql<boolean>`s.company_id=${actor.companyId}::uuid`,
            cashSessionScope(actor.companyId, scopes),
          ];
          if (id) where.push(sql<boolean>`s.id=${id}::uuid`);
          if (filters.branch_id) where.push(sql<boolean>`s.branch_id=${filters.branch_id}::uuid`);
          if (filters.counter_id)
            where.push(sql<boolean>`s.counter_id=${filters.counter_id}::uuid`);
          if (filters.cashier_id)
            where.push(sql<boolean>`s.cashier_id=${filters.cashier_id}::uuid`);
          if (filters.status) where.push(sql<boolean>`s.status=${filters.status}`);
          if (cursor)
            where.push(
              sql<boolean>`(s.document_no,s.id)>(${cursor.document_no},${cursor.id}::uuid)`,
            );
          const result =
            await sql<CashSessionHeader>`SELECT s.id,s.branch_id,s.counter_id,s.cashier_id,
          s.document_no,s.status,s.version_no,
          to_char(s.opened_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS opened_at,
          s.opening_amount::text,s.expected_amount_cache::text,s.actual_amount_cache::text,s.variance_amount_cache::text,
          to_char(s.closed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS closed_at,
          s.closed_by,s.reopen_count FROM cash_sessions s
          WHERE ${sql.join(where, sql` AND `)} ORDER BY s.document_no,s.id LIMIT ${id ? 1 : filters.page_size + 1}`.execute(
              trx,
            );
          if (id && !result.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Cash session not found');
          const parsed = z
            .array(header)
            .safeParse(result.rows.slice(0, id ? 1 : filters.page_size));
          if (!parsed.success)
            throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Cash session header is unavailable');
          const items = parsed.data,
            last = items.at(-1);
          return {
            items,
            dataAsOf: identity.rows[0].captured_at.toISOString(),
            next:
              !id && result.rows.length > filters.page_size && last
                ? Buffer.from(
                    JSON.stringify({ binding, document_no: last.document_no, id: last.id }),
                  ).toString('base64url')
                : null,
            coverage: 'HEADER_ONLY' as const,
            reconciliationStatus: 'UNAVAILABLE' as const,
          };
        });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        ['42P01', '42703'].includes(String(error.code))
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Cash session schema is unavailable');
      throw error;
    }
  }
}
