import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { uuid } from './cash-payment-contract.js';
export const paymentMethodType = z.enum([
  'CASH',
  'BANK_TRANSFER',
  'QRIS',
  'CARD',
  'GIRO',
  'DEPOSIT',
  'RECEIVABLE',
  'POINTS',
  'OTHER',
]);
export const paymentMethodRecord = z
  .object({
    id: uuid,
    company_id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(96),
    method_type: paymentMethodType,
    requires_reference: z.boolean(),
    creates_receivable: z.boolean(),
    creates_deposit: z.boolean(),
    settlement_account_code: z.string().max(64).nullable(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict();
export const paymentMethodPage = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(2048).optional(),
    search: z.string().trim().max(160).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    method_type: paymentMethodType.optional(),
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
@Injectable()
export class PaymentMethodReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}
  async read(rawActor: ActorContext, raw: unknown, id?: string) {
    const actor = Object.freeze(actorSchema.parse(rawActor)),
      { cursor: rawCursor, ...filters } = paymentMethodPage.parse(raw),
      target = id ? uuid.parse(id) : null;
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          const authority = async () => {
            const result =
              await sql<unknown>`SELECT s.selected_branch_id,s.selected_warehouse_id,s.selected_counter_id FROM user_sessions s JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id JOIN companies c ON c.id=s.company_id WHERE s.company_id=${actor.companyId} AND s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now() AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active FOR SHARE OF s,u NOWAIT`.execute(
                trx,
              );
            if (result.rows.length !== 1)
              throw new AppError(
                401,
                'AUTH_SESSION_REVOKED',
                'Current authenticated session required',
              );
            const parsed = contextSchema.safeParse(result.rows[0]);
            if (!parsed.success)
              throw new AppError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Current master context unavailable',
              );
            const context = parsed.data;
            if (!(await this.access.hasPermission(actor, 'master.payment_method.read', trx)))
              throw new AppError(403, 'FORBIDDEN', 'Payment method read permission required');
            const scopes = await this.access.scopes(actor, trx);
            if (
              !this.access.isContextAllowed(scopes, actor.companyId) ||
              !this.access.isContextAllowed(
                scopes,
                actor.companyId,
                context.selected_branch_id,
                context.selected_warehouse_id,
                context.selected_counter_id,
              )
            )
              throw new AppError(
                403,
                'SCOPE_FORBIDDEN',
                'Canonical global master requires company and current context authority',
              );
            return createHash('sha256')
              .update(
                JSON.stringify({
                  actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                  context,
                  filters,
                  scopes: scopes
                    .map(
                      (s) => `${s.source}:${s.source_id}:${s.scope_type}:${s.scope_id}:${s.effect}`,
                    )
                    .sort(),
                }),
              )
              .digest('hex');
          };
          const binding = await authority();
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
                'Invalid payment method cursor',
              );
            }
            if (cursor.binding !== binding || target)
              throw AppError.validation(
                'cursor',
                'INVALID_CURSOR',
                'Refresh after filter or authority changes',
              );
          }
          const where: RawBuilder<boolean>[] = [
            sql<boolean>`m.company_id=${actor.companyId}::uuid AND m.deleted_at IS NULL`,
          ];
          if (target) where.push(sql<boolean>`m.id=${target}::uuid`);
          if (filters.active !== undefined) where.push(sql<boolean>`m.active=${filters.active}`);
          if (filters.method_type) where.push(sql<boolean>`m.method_type=${filters.method_type}`);
          if (filters.search) {
            const pattern = `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`;
            where.push(sql<boolean>`(m.code ILIKE ${pattern} OR m.name ILIKE ${pattern})`);
          }
          if (cursor) where.push(sql<boolean>`m.id>${cursor.id}::uuid`);
          const at = (
            await sql<{ captured_at: unknown }>`SELECT clock_timestamp() AS captured_at`.execute(
              trx,
            )
          ).rows[0]?.captured_at;
          if (!(at instanceof Date) || !Number.isFinite(at.getTime()))
            throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Master capture time unavailable');
          const result =
            await sql<unknown>`SELECT m.id,m.company_id,m.code,m.name,m.method_type,m.requires_reference,m.creates_receivable,m.creates_deposit,m.settlement_account_code,m.active,m.version_no FROM payment_methods m WHERE ${sql.join(where, sql` AND `)} ORDER BY m.id LIMIT ${target ? 1 : filters.page_size + 1}`.execute(
              trx,
            );
          const rows = z
            .array(paymentMethodRecord)
            .max(target ? 1 : filters.page_size + 1)
            .safeParse(result.rows);
          if (
            !rows.success ||
            rows.data.some(
              (v) =>
                v.company_id !== actor.companyId ||
                (target !== null && v.id !== target) ||
                (filters.active !== undefined && v.active !== filters.active) ||
                (filters.method_type !== undefined && v.method_type !== filters.method_type),
            ) ||
            new Set(rows.data.map((v) => v.id)).size !== rows.data.length
          )
            throw new AppError(
              503,
              'DEPENDENCY_UNAVAILABLE',
              'Canonical payment method metadata unavailable',
            );
          if (target && !rows.data.length)
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment method not found');
          if ((await authority()) !== binding)
            throw new AppError(409, 'STATE_CONFLICT', 'Master read authority changed', false);
          const items = rows.data.slice(0, target ? 1 : filters.page_size),
            last = items.at(-1);
          return {
            items,
            next:
              !target && rows.data.length > filters.page_size && last
                ? Buffer.from(JSON.stringify({ binding, id: last.id })).toString('base64url')
                : null,
            dataAsOf: at.toISOString(),
          };
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Payment method schema unavailable');
      if (['55P03', '40P01', '40001'].includes(code))
        throw new AppError(409, 'STATE_CONFLICT', 'Master read state changed', false);
      throw error;
    }
  }
}
