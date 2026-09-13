import { randomUUID, createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';

interface IdempotencyRow {
  id: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: JsonValue | null;
  expires_at: Date;
}

export interface IdempotencyClaim {
  id: string;
  replay: boolean;
  responseCode?: number;
  responseJson?: JsonValue;
  resourceType?: string;
  resourceId?: string;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(',')}}`;
}

const secretKey =
  /(?:password|(?:^|_)token|secret|authorization|cookie|challenge_code|recovery_code)$/i;

function containsSecret(value: unknown, parent = ''): boolean {
  if (secretKey.test(parent)) return true;
  if (Array.isArray(value)) return value.some((item) => containsSecret(item, parent));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, child]) => containsSecret(child, key));
  }
  return false;
}

@Injectable()
export class IdempotencyService {
  requestHash(value: unknown): string {
    return createHash('sha256').update(canonicalize(value)).digest('hex');
  }

  async claim(
    trx: Transaction<DatabaseSchema>,
    input: {
      companyId: string;
      actorId: string | null;
      scope: string;
      key: string;
      requestHash: string;
      retentionDays?: number;
    },
  ): Promise<IdempotencyClaim> {
    if (!input.key || input.key.length > 128) {
      throw AppError.validation(
        'Idempotency-Key',
        'REQUIRED',
        'A valid Idempotency-Key is required',
      );
    }
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.companyId}:${input.scope}:${input.key}`}, 0))`.execute(
      trx,
    );
    const existing = await sql<IdempotencyRow>`
      SELECT id, request_hash, resource_type, resource_id, response_code, response_json, expires_at
      FROM idempotency_keys
      WHERE company_id = ${input.companyId} AND scope = ${input.scope} AND key_value = ${input.key}
      FOR UPDATE
    `.execute(trx);
    let row = existing.rows[0];
    if (row && row.expires_at <= new Date()) {
      await sql`DELETE FROM idempotency_keys WHERE id = ${row.id}`.execute(trx);
      row = undefined;
    }
    if (row) {
      if (row.request_hash !== input.requestHash) {
        throw new AppError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency key is bound to another request',
        );
      }
      if (row.response_code === null || row.response_json === null) {
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'The original request is still in progress',
          true,
        );
      }
      return {
        id: row.id,
        replay: true,
        responseCode: row.response_code,
        responseJson: row.response_json,
        ...(row.resource_type ? { resourceType: row.resource_type } : {}),
        ...(row.resource_id ? { resourceId: row.resource_id } : {}),
      };
    }
    const id = randomUUID();
    await sql`
      INSERT INTO idempotency_keys(
        id, company_id, scope, key_value, request_hash, expires_at, created_by
      ) VALUES (
        ${id}, ${input.companyId}, ${input.scope}, ${input.key}, ${input.requestHash},
        now() + (${input.retentionDays ?? 7} * interval '1 day'), ${input.actorId}
      )
    `.execute(trx);
    return { id, replay: false };
  }

  async complete(
    trx: Transaction<DatabaseSchema>,
    input: {
      id: string;
      actorId: string | null;
      responseCode: number;
      responseJson: JsonValue;
      resourceType?: string;
      resourceId?: string;
    },
  ): Promise<void> {
    if (containsSecret(input.responseJson)) {
      throw new Error('Sensitive values are prohibited from idempotency response_json');
    }
    await sql`
      UPDATE idempotency_keys SET
        response_code = ${input.responseCode},
        response_json = ${JSON.stringify(input.responseJson)}::jsonb,
        resource_type = ${input.resourceType ?? null},
        resource_id = ${input.resourceId ?? null},
        version_no = version_no + 1,
        updated_at = now(),
        updated_by = ${input.actorId}
      WHERE id = ${input.id}
    `.execute(trx);
  }

  async abandon(trx: Transaction<DatabaseSchema>, id: string): Promise<void> {
    await sql`
      DELETE FROM idempotency_keys
      WHERE id = ${id} AND response_code IS NULL AND response_json IS NULL
    `.execute(trx);
  }
}
