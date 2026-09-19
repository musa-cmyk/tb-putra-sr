import { Injectable } from '@nestjs/common';
import {
  appendOutboxEvent,
  type AppendOutboxEventInput,
  type DatabaseSchema,
} from '@tbpsr/database';
import type { Transaction } from 'kysely';

@Injectable()
export class OutboxService {
  async append(trx: Transaction<DatabaseSchema>, input: AppendOutboxEventInput): Promise<string> {
    return appendOutboxEvent(trx, input);
  }
}
