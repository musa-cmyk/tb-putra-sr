import { Injectable } from '@nestjs/common';
import { appendAuditLog, type AppendAuditLogInput, type DatabaseSchema } from '@tbpsr/database';
import type { Transaction } from 'kysely';

@Injectable()
export class AuditService {
  async append(trx: Transaction<DatabaseSchema>, input: AppendAuditLogInput): Promise<string> {
    return appendAuditLog(trx, input);
  }
}
