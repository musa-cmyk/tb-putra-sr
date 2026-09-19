import { createHash, randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema, JsonValue } from './types.js';

const sensitiveKey = /(password|token|secret|authorization|cookie|code_hash|csrf)/i;

function redact(value: unknown): JsonValue {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
    return value as JsonValue;
  }
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        key,
        sensitiveKey.test(key) ? '[REDACTED]' : redact(child),
      ]),
    );
  }
  return '[UNSUPPORTED]';
}

function stable(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
    .join(',')}}`;
}

export interface AppendAuditLogInput {
  companyId: string;
  actorUserId: string | null;
  actorType: 'USER' | 'SYSTEM';
  action: string;
  entityType: string;
  entityId: string;
  requestId: string;
  branchId?: string | null;
  reasonCodeId?: string | null;
  before?: unknown;
  after?: unknown;
  ipHash?: string | null;
}

export async function appendAuditLog(
  trx: Transaction<DatabaseSchema>,
  input: AppendAuditLogInput,
): Promise<string> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audit:${input.companyId}`}, 0))`.execute(
    trx,
  );
  const previous = await sql<{ entry_hash: string; occurred_at: Date }>`
    SELECT entry_hash,occurred_at FROM audit_logs
    WHERE company_id = ${input.companyId}
    ORDER BY occurred_at DESC, id DESC LIMIT 1
  `.execute(trx);
  const id = randomUUID();
  const wallClock = Date.now();
  const previousTime = previous.rows[0]?.occurred_at.getTime() ?? 0;
  const occurredAt = new Date(Math.max(wallClock, previousTime + 1)).toISOString();
  const before = input.before === undefined ? null : redact(input.before);
  const after = input.after === undefined ? null : redact(input.after);
  const prevHash = previous.rows[0]?.entry_hash ?? null;
  const payload = stable({
    id,
    company_id: input.companyId,
    actor_user_id: input.actorUserId,
    actor_type: input.actorType,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId,
    request_id: input.requestId,
    occurred_at: occurredAt,
    branch_id: input.branchId ?? null,
    reason_code_id: input.reasonCodeId ?? null,
    ip_hash: input.ipHash ?? null,
    prev_hash: prevHash,
    before_json: before,
    after_json: after,
  });
  const entryHash = createHash('sha256').update(payload).digest('hex');
  await sql`
    INSERT INTO audit_logs(
      id, company_id, occurred_at, actor_user_id, actor_type, action, entity_type,
      entity_id, branch_id, reason_code_id, before_json, after_json, request_id,
      ip_hash, prev_hash, entry_hash
    ) VALUES (
      ${id}, ${input.companyId}, ${occurredAt}, ${input.actorUserId}, ${input.actorType},
      ${input.action}, ${input.entityType}, ${input.entityId}, ${input.branchId ?? null},
      ${input.reasonCodeId ?? null}, ${before === null ? null : JSON.stringify(before)}::jsonb,
      ${after === null ? null : JSON.stringify(after)}::jsonb, ${input.requestId},
      ${input.ipHash ?? null}, ${prevHash}, ${entryHash}
    )
  `.execute(trx);
  return id;
}

export interface AppendOutboxEventInput {
  companyId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  requestId: string;
  causationId?: string;
  payload?: Record<string, JsonValue>;
}

export async function appendOutboxEvent(
  trx: Transaction<DatabaseSchema>,
  input: AppendOutboxEventInput,
): Promise<string> {
  const id = randomUUID();
  const payload = {
    ...(input.payload ?? {}),
    event_id: id,
    request_id: input.requestId,
    correlation_id: input.requestId,
    causation_id: input.causationId ?? input.requestId,
  };
  await sql`
    INSERT INTO outbox_events(
      id, company_id, occurred_at, aggregate_type, aggregate_id, event_type, payload_json
    ) VALUES (
      ${id}, ${input.companyId}, now(), ${input.aggregateType}, ${input.aggregateId},
      ${input.eventType}, ${JSON.stringify(payload)}::jsonb
    )
  `.execute(trx);
  return id;
}
