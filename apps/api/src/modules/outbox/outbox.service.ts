import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';

@Injectable()
export class OutboxService {
  async append(
    trx: Transaction<DatabaseSchema>,
    input: {
      companyId: string;
      aggregateType: string;
      aggregateId: string;
      eventType: string;
      requestId: string;
      causationId?: string;
      payload?: Record<string, JsonValue>;
    },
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
}
