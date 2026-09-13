import { Controller, Get, Query, Req } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import type { Database, JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { RequireCompanyContext, RequirePermission } from '../../common/decorators.js';
import { AppError, success, type AuthenticatedRequest } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';

const querySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().min(1).max(512).optional(),
    action: z.string().max(64).optional(),
    entity_type: z.string().max(64).optional(),
    entity_id: z.string().uuid().optional(),
    actor_user_id: z.string().uuid().optional(),
  })
  .strict();

const cursorSchema = z.object({
  occurred_at: z.iso.datetime({ offset: true }),
  id: z.string().uuid(),
});

function decodeCursor(value: string | undefined): { occurred_at: string; id: string } | null {
  if (!value) return null;
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    throw new Error('INVALID_AUDIT_CURSOR');
  }
}

function encodeCursor(occurredAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ occurred_at: occurredAt.toISOString(), id })).toString(
    'base64url',
  );
}

@Controller('audit-logs')
@RequirePermission('audit.read')
@RequireCompanyContext()
export class AuditQueryController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest, @Query() raw: unknown) {
    const query = querySchema.parse(raw);
    let cursor: ReturnType<typeof decodeCursor>;
    try {
      cursor = decodeCursor(query.cursor);
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
    const result = await sql<{
      id: string;
      occurred_at: Date;
      actor_user_id: string | null;
      actor_type: string;
      action: string;
      entity_type: string;
      entity_id: string;
      branch_id: string | null;
      reason_code_id: string | null;
      before_json: JsonValue | null;
      after_json: JsonValue | null;
      request_id: string | null;
      prev_hash: string | null;
      entry_hash: string;
    }>`
      SELECT id, occurred_at, actor_user_id, actor_type, action, entity_type, entity_id,
             branch_id, reason_code_id, before_json, after_json, request_id, prev_hash, entry_hash
      FROM audit_logs
      WHERE company_id=${request.actor.companyId}
        ${cursor ? sql`AND (occurred_at,id) < (${cursor.occurred_at},${cursor.id}::uuid)` : sql``}
        ${query.action ? sql`AND action = ${query.action}` : sql``}
        ${query.entity_type ? sql`AND entity_type = ${query.entity_type}` : sql``}
        ${query.entity_id ? sql`AND entity_id = ${query.entity_id}` : sql``}
        ${query.actor_user_id ? sql`AND actor_user_id = ${query.actor_user_id}` : sql``}
      ORDER BY occurred_at DESC, id DESC LIMIT ${query.limit + 1}
    `.execute(this.db);
    const more = result.rows.length > query.limit;
    const rows = more ? result.rows.slice(0, query.limit) : result.rows;
    const data = rows.map((row) => ({ ...row, occurred_at: row.occurred_at.toISOString() }));
    return success(request, data, {
      page_size: data.length,
      next_cursor: more ? encodeCursor(rows.at(-1)!.occurred_at, rows.at(-1)!.id) : null,
    });
  }
}
