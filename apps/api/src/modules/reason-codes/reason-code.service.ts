import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';

const filterText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !v.includes('\0'));
export const reasonPageSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    search: filterText(120).optional(),
    module: filterText(48).optional(),
    active: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .strict();
const recordSchema = z
  .object({
    id: z.string().uuid(),
    module: z.string(),
    code: z.string(),
    name: z.string(),
    requires_note: z.boolean(),
    requires_attachment: z.boolean(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict();
const cursorSchema = z
  .object({
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    module: z.string().max(48),
    code: z.string().max(48),
    id: z.string().uuid(),
  })
  .strict();
export type ReasonCodeRecord = z.output<typeof recordSchema>;

@Injectable()
export class ReasonCodeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}

  async read(actor: ActorContext, input: z.output<typeof reasonPageSchema>, id?: string) {
    if (id) id = z.string().uuid().parse(id).toLowerCase();
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          await sql`SET TRANSACTION READ ONLY`.execute(trx);
          const session = await sql<{
            captured_at: Date;
          }>`SELECT now() AS captured_at FROM user_sessions s
          JOIN users u ON u.id=s.user_id AND u.company_id=s.company_id
          JOIN companies c ON c.id=s.company_id
          WHERE s.id=${actor.sessionId} AND s.user_id=${actor.userId} AND s.company_id=${actor.companyId}
            AND s.security_epoch=${actor.securityEpoch} AND s.status='ACTIVE' AND s.revoked_at IS NULL
            AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
            AND u.active=true AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active=true`.execute(
            trx,
          );
          if (!session.rows[0])
            throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is not active');
          if (!(await this.access.hasPermission(actor, 'admin.reason_code.read', trx)))
            throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
          const scopes = await this.access.scopes(actor, trx);
          // This canonical master has company ownership, not an implied branch/warehouse.
          if (!this.access.isContextAllowed(scopes, actor.companyId))
            throw new AppError(403, 'SCOPE_FORBIDDEN', 'Company scope is required');
          const binding = createHash('sha256')
            .update(
              JSON.stringify({
                actor: [actor.companyId, actor.userId, actor.sessionId, actor.securityEpoch],
                filters: [
                  input.limit,
                  input.search ?? '',
                  input.module ?? '',
                  input.active ?? null,
                ],
                scopes: scopes.map((s) => `${s.scope_type}:${s.scope_id}:${s.effect}`).sort(),
              }),
            )
            .digest('hex');
          let cursor: z.output<typeof cursorSchema> | undefined;
          if (input.cursor) {
            try {
              cursor = cursorSchema.parse(
                JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')),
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
          const where = [sql<boolean>`r.company_id=${actor.companyId} AND r.deleted_at IS NULL`];
          if (id) where.push(sql<boolean>`r.id=${id}::uuid`);
          if (input.module) where.push(sql<boolean>`r.module=${input.module}`);
          if (input.active !== undefined) where.push(sql<boolean>`r.active=${input.active}`);
          if (input.search) {
            const pattern = `%${input.search.replace(/[\\%_]/g, '\\$&')}%`;
            where.push(sql<boolean>`(r.code ILIKE ${pattern} OR r.name ILIKE ${pattern})`);
          }
          if (cursor)
            where.push(
              sql<boolean>`(r.module,r.code,r.id)>(${cursor.module},${cursor.code},${cursor.id}::uuid)`,
            );
          const result = await sql<ReasonCodeRecord>`SELECT r.id,r.module,r.code,r.name,
          r.requires_note,r.requires_attachment,r.active,r.version_no FROM reason_codes r
          WHERE ${sql.join(where, sql` AND `)} ORDER BY r.module,r.code,r.id LIMIT ${id ? 1 : input.limit + 1}`.execute(
            trx,
          );
          if (id && !result.rows[0])
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Reason code was not found');
          const parsed = z
            .array(recordSchema)
            .safeParse(result.rows.slice(0, id ? 1 : input.limit));
          if (!parsed.success)
            throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Reason code view is unavailable');
          const last = parsed.data.at(-1);
          return {
            items: parsed.data,
            dataAsOf: session.rows[0].captured_at.toISOString(),
            next:
              !id && result.rows.length > input.limit && last
                ? Buffer.from(
                    JSON.stringify({ binding, module: last.module, code: last.code, id: last.id }),
                  ).toString('base64url')
                : null,
          };
        });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        ['42P01', '42703'].includes(String(error.code))
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Reason code view is unavailable');
      throw error;
    }
  }
}
