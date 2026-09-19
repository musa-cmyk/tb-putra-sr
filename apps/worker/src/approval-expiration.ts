import { randomUUID } from 'node:crypto';
import {
  appendAuditLog,
  appendOutboxEvent,
  type ApprovalRequestStatus,
  type ApprovalScopeType,
  type Database,
  type DatabaseSchema,
  type JsonValue,
} from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';

const openStatuses = new Set<ApprovalRequestStatus>(['PENDING', 'IN_REVIEW']);

interface ExpirationCandidate {
  id: string;
}

interface ExpirationRow {
  id: string;
  company_id: string;
  status: ApprovalRequestStatus;
  version_no: number;
  approval_policy_version_no: number;
  subject_type: string;
  subject_id: string;
  scope_type: ApprovalScopeType;
  scope_id: string;
  expires_at: Date | null;
}

export interface ApprovalExpirationResult {
  claimed: number;
  expired: number;
}

export interface ApprovalExpirationDependencies {
  appendAudit: typeof appendAuditLog;
  appendOutbox: typeof appendOutboxEvent;
}

const defaultDependencies: ApprovalExpirationDependencies = {
  appendAudit: appendAuditLog,
  appendOutbox: appendOutboxEvent,
};

export class ApprovalExpirationService {
  constructor(
    private readonly db: Database,
    private readonly dependencies: ApprovalExpirationDependencies = defaultDependencies,
  ) {}

  async runBatch(batchSize = 100): Promise<ApprovalExpirationResult> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new RangeError('Approval expiration batch size must be between 1 and 500');
    }
    return this.db.transaction().execute(async (transaction) => {
      const candidates = await sql<ExpirationCandidate>`
        SELECT id
        FROM approval_requests
        WHERE status IN ('PENDING','IN_REVIEW')
          AND expires_at IS NOT NULL
          AND expires_at<=clock_timestamp()
        ORDER BY expires_at,id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `.execute(transaction);

      await this.acquireAuditLocks(transaction, candidates.rows);
      let expired = 0;
      for (const candidate of candidates.rows) {
        const row = await this.readLockedCandidate(transaction, candidate.id);
        if (!row || !openStatuses.has(row.status) || row.expires_at === null) continue;
        const now = await this.databaseTime(transaction);
        if (row.expires_at > now) continue;

        const versionAfter = row.version_no + 1;
        const update = await sql<{ version_no: number; decision_at: Date }>`
          UPDATE approval_requests
          SET status='EXPIRED',version_no=${versionAfter},current_approver_role_id=NULL,
              decision_at=${now.toISOString()},updated_at=${now.toISOString()},updated_by=NULL
          WHERE id=${row.id} AND company_id=${row.company_id}
            AND status IN ('PENDING','IN_REVIEW')
            AND expires_at IS NOT NULL AND expires_at<=clock_timestamp()
          RETURNING version_no,decision_at
        `.execute(transaction);
        const updated = update.rows[0];
        if (!updated) continue;

        const correlationId = randomUUID();
        const evidence = {
          approval_request_id: row.id,
          subject_type: row.subject_type,
          subject_id: row.subject_id,
          status: 'EXPIRED',
          version_no: updated.version_no,
          approval_policy_version_no: row.approval_policy_version_no,
          scope_type: row.scope_type,
          scope_id: row.scope_id,
          expired_at: updated.decision_at.toISOString(),
        } satisfies Record<string, JsonValue>;
        await this.dependencies.appendAudit(transaction, {
          companyId: row.company_id,
          actorUserId: null,
          actorType: 'SYSTEM',
          action: 'approval.request.expired',
          entityType: 'approval_request',
          entityId: row.id,
          requestId: correlationId,
          before: { status: row.status, version_no: row.version_no },
          after: evidence,
        });
        await this.dependencies.appendOutbox(transaction, {
          companyId: row.company_id,
          aggregateType: 'approval_request',
          aggregateId: row.id,
          eventType: 'approval.expired',
          requestId: correlationId,
          payload: evidence,
        });
        expired += 1;
      }
      return { claimed: candidates.rows.length, expired };
    });
  }

  private async acquireAuditLocks(
    transaction: Transaction<DatabaseSchema>,
    candidates: ExpirationCandidate[],
  ): Promise<void> {
    if (candidates.length === 0) return;
    const companies = await sql<{ company_id: string }>`
      SELECT DISTINCT company_id
      FROM approval_requests
      WHERE id IN (${sql.join(candidates.map((candidate) => candidate.id))})
      ORDER BY company_id
    `.execute(transaction);
    for (const company of companies.rows) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audit:${company.company_id}`},0))`.execute(
        transaction,
      );
    }
  }

  private async readLockedCandidate(
    transaction: Transaction<DatabaseSchema>,
    id: string,
  ): Promise<ExpirationRow | undefined> {
    const result = await sql<ExpirationRow>`
      SELECT id,company_id,status,version_no,approval_policy_version_no,subject_type,
             subject_id,scope_type,scope_id,expires_at
      FROM approval_requests
      WHERE id=${id}
      FOR UPDATE
    `.execute(transaction);
    return result.rows[0];
  }

  private async databaseTime(transaction: Transaction<DatabaseSchema>): Promise<Date> {
    const result = await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(transaction);
    const now = result.rows[0]?.now;
    if (!now) throw new Error('Database time was unavailable');
    return now;
  }
}
