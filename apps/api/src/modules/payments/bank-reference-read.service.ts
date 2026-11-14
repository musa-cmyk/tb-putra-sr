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
import { AuditService } from '../audit/audit.service.js';
import { uuid } from './cash-payment-contract.js';
// Safe reference projection only. Neither account number (even its stored masked
// column), account holder nor settlement/account verification evidence is selected.
export const bankReferenceRecord = z
  .object({
    id: uuid,
    company_id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(120),
    branch_id: uuid.nullable(),
    branch_code: z.string().min(1).max(32).nullable(),
    branch_name: z.string().min(1).max(160).nullable(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict()
  .superRefine((v, c) => {
    if (
      (v.branch_id === null) !== (v.branch_code === null) ||
      (v.branch_id === null) !== (v.branch_name === null)
    )
      c.addIssue({ code: 'custom', message: 'Canonical branch reference unavailable' });
  });
export const bankReferenceQuery = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    search: z.string().trim().max(160).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();
const actorSchema = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative(),
    requestId: z.string().min(1),
  })
  .strict();
const contextSchema = z
  .object({
    selected_branch_id: uuid.nullable(),
    selected_warehouse_id: uuid.nullable(),
    selected_counter_id: uuid.nullable(),
  })
  .strict();
const cursorSchema = z.object({ binding: z.string().regex(/^[a-f0-9]{64}$/), id: uuid }).strict();
// A bank reference's own resource path is COMPANY + its optional BRANCH.
// Warehouse/counter scopes do not grant a branch bank. They still apply to the
// currently selected context in the authority check below. UUID equality is native.
export function bankReferenceScope(company: string, scopes: EffectiveScope[]): RawBuilder<boolean> {
  const match = (s: EffectiveScope) =>
    s.scope_type === 'COMPANY'
      ? sql<boolean>`${s.scope_id}::uuid=${company}::uuid`
      : s.scope_type === 'BRANCH'
        ? sql<boolean>`(b.branch_id IS NOT NULL AND b.branch_id=${s.scope_id}::uuid)`
        : sql<boolean>`false`;
  const allow = scopes.filter((s) => s.effect === 'ALLOW').map(match),
    deny = scopes.filter((s) => s.effect === 'DENY').map(match);
  return sql<boolean>`(${allow.length ? sql.join(allow, sql` OR `) : sql`false`}) AND NOT (${deny.length ? sql.join(deny, sql` OR `) : sql`false`})`;
}
@Injectable()
export class BankReferenceReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
  ) {}
  async read(rawActor: ActorContext, raw: unknown, rawId?: string) {
    const actor = Object.freeze(actorSchema.parse(rawActor)),
      { cursor: rawCursor, ...filters } = bankReferenceQuery.parse(raw),
      target = rawId === undefined ? null : uuid.parse(rawId);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          const authority = async () => {
            const result =
              await sql<unknown>`SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id FROM user_sessions s
            JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id JOIN companies c ON c.id=s.company_id
            WHERE s.company_id=${actor.companyId} AND s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.security_epoch=${actor.securityEpoch}
              AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
              AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active FOR SHARE OF s,u NOWAIT`.execute(
                trx,
              );
            if (result.rows.length !== 1)
              throw new AppError(
                401,
                'AUTH_SESSION_REVOKED',
                'Current authenticated session required',
              );
            const context = contextSchema.safeParse(result.rows[0]);
            if (!context.success)
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Current bank reference context unavailable',
              );
            if (!(await this.access.hasPermission(actor, 'master.bank.read', trx)))
              throw new AppError(403, 'FORBIDDEN', 'Bank reference read permission required');
            const scopes = await this.access.scopes(actor, trx),
              c = context.data;
            if (
              !this.access.isContextAllowed(
                scopes,
                actor.companyId,
                c.selected_branch_id,
                c.selected_warehouse_id,
                c.selected_counter_id,
              )
            )
              throw new AppError(
                403,
                'SCOPE_FORBIDDEN',
                'Current bank reference context outside authority',
              );
            return {
              scopes,
              binding: createHash('sha256')
                .update(
                  JSON.stringify({
                    actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                    context: c,
                    filters,
                    scopes: scopes
                      .map(
                        (s) =>
                          `${s.source}:${s.source_id}:${s.scope_type}:${s.scope_id}:${s.effect}`,
                      )
                      .sort(),
                  }),
                )
                .digest('hex'),
            };
          };
          const current = await authority();
          let cursor: z.output<typeof cursorSchema> | undefined;
          if (rawCursor) {
            try {
              cursor = cursorSchema.parse(
                JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')),
              );
            } catch {
              throw AppError.validation(
                'cursor',
                'INVALID_CURSOR',
                'Invalid bank reference cursor',
              );
            }
            if (cursor.binding !== current.binding || target)
              throw AppError.validation(
                'cursor',
                'INVALID_CURSOR',
                'Refresh after filters or authority change',
              );
          }
          const where: RawBuilder<boolean>[] = [
            sql<boolean>`b.company_id=${actor.companyId}::uuid AND b.deleted_at IS NULL`,
            bankReferenceScope(actor.companyId, current.scopes),
          ];
          if (target) where.push(sql<boolean>`b.id=${target}::uuid`);
          if (filters.active !== undefined) where.push(sql<boolean>`b.active=${filters.active}`);
          if (filters.search) {
            const pattern = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
            where.push(sql<boolean>`(b.code ILIKE ${pattern} OR b.name ILIKE ${pattern})`);
          }
          if (cursor) where.push(sql<boolean>`b.id>${cursor.id}::uuid`);
          const result =
            await sql<unknown>`SELECT b.id,b.company_id,b.code,b.name,b.branch_id,r.code AS branch_code,r.name AS branch_name,b.active,b.version_no
          FROM banks b LEFT JOIN branches r ON r.company_id=b.company_id AND r.id=b.branch_id WHERE ${sql.join(where, sql` AND `)} ORDER BY b.id LIMIT ${target ? 1 : filters.page_size + 1}`.execute(
              trx,
            );
          const parsed = z
            .array(bankReferenceRecord)
            .max(target ? 1 : filters.page_size + 1)
            .safeParse(result.rows);
          if (
            !parsed.success ||
            parsed.data.some(
              (v) =>
                v.company_id !== actor.companyId ||
                (target && v.id !== target) ||
                (filters.active !== undefined && v.active !== filters.active) ||
                !this.access.isContextAllowed(current.scopes, actor.companyId, v.branch_id),
            ) ||
            new Set(parsed.data.map((v) => v.id)).size !== parsed.data.length
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Canonical bank reference data unavailable',
            );
          if (target && !parsed.data.length)
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Bank reference not found');
          const at = (
            await sql<{ captured_at: unknown }>`SELECT clock_timestamp() AS captured_at`.execute(
              trx,
            )
          ).rows[0]?.captured_at;
          if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Bank reference capture time unavailable',
            );
          const items = parsed.data.slice(0, target ? 1 : filters.page_size),
            last = items.at(-1);
          await this.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: 'master.bank.read',
            // A LIST has no single bank; audit it as the company-scoped collection
            // (same convention as customer-master `${kind}_list`).
            entityType: target ? 'bank' : 'bank_list',
            entityId: target ?? actor.companyId,
            requestId: actor.requestId,
            after: {
              projection: 'REFERENCE_ONLY',
              operation: target ? 'DETAIL' : 'LIST',
              returned_count: items.length,
              filter_keys: Object.keys(filters),
            },
          });
          if ((await authority()).binding !== current.binding)
            throw new AppError(409, 'STATE_CONFLICT', 'Bank reference authority changed');
          return {
            items,
            next:
              !target && parsed.data.length > filters.page_size && last
                ? Buffer.from(JSON.stringify({ binding: current.binding, id: last.id })).toString(
                    'base64url',
                  )
                : null,
            dataAsOf: at.toISOString(),
          };
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Bank reference schema unavailable');
      if (['55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Bank reference read state changed');
      throw error;
    }
  }
}
