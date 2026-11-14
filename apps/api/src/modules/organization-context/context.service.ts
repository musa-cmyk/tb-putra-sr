import { Inject, Injectable } from '@nestjs/common';
import type { ApiConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { signAccessToken } from '@tbpsr/security';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE, SERVER_CONFIG } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

interface ContextRow {
  company_id: string;
  company_code: string;
  company_name: string;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  counter_id: string | null;
  counter_code: string | null;
  counter_name: string | null;
}

@Injectable()
export class ContextService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SERVER_CONFIG) private readonly config: ApiConfig,
    private readonly access: AccessPolicyService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
  ) {}

  async allowed(actor: ActorContext): Promise<Record<string, JsonValue>> {
    const scopes = await this.access.scopes(actor);
    const result = await sql<ContextRow>`
      SELECT c.id AS company_id, c.code AS company_code, c.name AS company_name,
             b.id AS branch_id, b.code AS branch_code, b.name AS branch_name,
             w.id AS warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name,
             ctr.id AS counter_id, ctr.code AS counter_code, ctr.name AS counter_name
      FROM companies c
      LEFT JOIN branches b ON b.company_id=c.id AND b.active=true AND b.deleted_at IS NULL
      LEFT JOIN warehouses w ON w.company_id=c.id AND w.branch_id=b.id AND w.active=true AND w.deleted_at IS NULL
      LEFT JOIN counters ctr ON ctr.company_id=c.id AND ctr.branch_id=b.id
        AND ctr.default_warehouse_id=w.id AND ctr.active=true AND ctr.deleted_at IS NULL
      WHERE c.id=${actor.companyId} AND c.active=true
      ORDER BY b.code, w.code, ctr.code
    `.execute(this.db);
    const rows = result.rows.filter((row) =>
      this.access.isContextAllowed(
        scopes,
        row.company_id,
        row.branch_id,
        row.warehouse_id,
        row.counter_id,
      ),
    );
    return {
      companies: rows.length
        ? [{ id: rows[0]!.company_id, code: rows[0]!.company_code, name: rows[0]!.company_name }]
        : [],
      branches: this.unique(rows, 'branch_id', 'branch_code', 'branch_name'),
      warehouses: this.unique(
        rows,
        'warehouse_id',
        'warehouse_code',
        'warehouse_name',
        'branch_id',
      ),
      counters: this.unique(rows, 'counter_id', 'counter_code', 'counter_name', 'branch_id'),
      combinations: rows.map((row) => ({
        company_id: row.company_id,
        branch_id: row.branch_id,
        warehouse_id: row.warehouse_id,
        counter_id: row.counter_id,
      })),
    };
  }

  async select(
    actor: ActorContext,
    idempotencyKey: string,
    expectedVersion: number,
    input: {
      company_id: string;
      branch_id?: string | null;
      warehouse_id?: string | null;
      counter_id?: string | null;
    },
  ): Promise<Record<string, JsonValue>> {
    if (input.company_id !== actor.companyId)
      throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
    const requestHash = this.idempotency.requestHash({ ...input, expectedVersion });
    const scopes = await this.access.scopes(actor);
    if (
      !this.access.isContextAllowed(
        scopes,
        input.company_id,
        input.branch_id,
        input.warehouse_id,
        input.counter_id,
      )
    ) {
      throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
    }
    const result = await this.db.transaction().execute(async (trx) => {
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'AUTH-06',
        key: idempotencyKey,
        requestHash,
      });
      if (claim.replay) return claim.responseJson as Record<string, JsonValue>;
      const session = await sql<{
        version_no: number;
        security_epoch: number;
        mfa_level: 'NONE' | 'TOTP' | 'RECOVERY';
        idle_expires_at: Date;
        selected_branch_id: string | null;
        selected_warehouse_id: string | null;
        selected_counter_id: string | null;
      }>`
        SELECT version_no, security_epoch, mfa_level, idle_expires_at,
               selected_branch_id, selected_warehouse_id, selected_counter_id
        FROM user_sessions
        WHERE id=${actor.sessionId} AND company_id=${actor.companyId} AND user_id=${actor.userId} AND status='ACTIVE'
        FOR UPDATE
      `.execute(trx);
      const current = session.rows[0];
      if (!current) throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session is no longer active');
      if (current.version_no !== expectedVersion)
        throw new AppError(409, 'VERSION_CONFLICT', 'Session version is stale');
      if (current.security_epoch !== actor.securityEpoch)
        throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Session authority has changed');
      try {
        // This session is already locked. Avoid waiting for an actor row held by
        // deactivation, and hold the actor FK before acquiring organization rows.
        const identity = await sql<{ id: string }>`SELECT id FROM users
          WHERE company_id=${actor.companyId} AND id=${actor.userId} AND active=true
            AND account_status='ACTIVE' AND deleted_at IS NULL FOR KEY SHARE NOWAIT`.execute(trx);
        if (!identity.rows[0])
          throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Actor is no longer active');
        await this.assertHierarchy(
          trx,
          actor.companyId,
          input.branch_id,
          input.warehouse_id,
          input.counter_id,
        );
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '55P03')
          throw new AppError(409, 'STATE_CONFLICT', 'Requested context references are busy', false);
        throw error;
      }
      const currentScopes = await this.access.scopes(actor, trx);
      if (
        !this.access.isContextAllowed(
          currentScopes,
          input.company_id,
          input.branch_id,
          input.warehouse_id,
          input.counter_id,
        )
      )
        throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
      const nextEpoch = current.security_epoch + 1;
      const nextVersion = current.version_no + 1;
      await sql`
        UPDATE user_sessions SET selected_branch_id=${input.branch_id ?? null},
          selected_warehouse_id=${input.warehouse_id ?? null}, selected_counter_id=${input.counter_id ?? null},
          security_epoch=${nextEpoch}, version_no=${nextVersion}, updated_at=now(), updated_by=${actor.userId}
        WHERE id=${actor.sessionId}
      `.execute(trx);
      const signed = signAccessToken(
        {
          iss: this.config.jwt.issuer,
          aud: this.config.jwt.audience,
          sub: actor.userId,
          session_id: actor.sessionId,
          company_id: actor.companyId,
          security_epoch: nextEpoch,
        },
        this.config.jwt.privateKeyPem,
        this.config.jwt.accessTtlSeconds,
      );
      const response = {
        context: {
          company_id: actor.companyId,
          branch_id: input.branch_id ?? null,
          warehouse_id: input.warehouse_id ?? null,
          counter_id: input.counter_id ?? null,
        },
        session_id: actor.sessionId,
        session_version_no: nextVersion,
        security_epoch: nextEpoch,
        token_type: 'Bearer',
        access_token: signed.token,
        expires_in: this.config.jwt.accessTtlSeconds,
        expires_at: new Date(signed.claims.exp * 1000).toISOString(),
      } satisfies Record<string, JsonValue>;
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'auth.session.context_changed',
        entityType: 'user_session',
        entityId: actor.sessionId,
        requestId: actor.requestId,
        before: {
          branch_id: current.selected_branch_id,
          warehouse_id: current.selected_warehouse_id,
          counter_id: current.selected_counter_id,
        },
        after: response.context,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'user_session',
        aggregateId: actor.sessionId,
        eventType: 'auth.session.context_changed',
        requestId: actor.requestId,
        payload: { security_epoch: nextEpoch },
      });
      const safeResponse: Record<string, JsonValue> = { ...response };
      delete safeResponse.access_token;
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: safeResponse,
        resourceType: 'user_session',
        resourceId: actor.sessionId,
      });
      return response;
    });
    if (typeof result.access_token !== 'string') {
      const nextEpoch = Number(result.security_epoch);
      const signed = signAccessToken(
        {
          iss: this.config.jwt.issuer,
          aud: this.config.jwt.audience,
          sub: actor.userId,
          session_id: actor.sessionId,
          company_id: actor.companyId,
          security_epoch: nextEpoch,
        },
        this.config.jwt.privateKeyPem,
        this.config.jwt.accessTtlSeconds,
      );
      result.access_token = signed.token;
      result.expires_at = new Date(signed.claims.exp * 1000).toISOString();
    }
    return result;
  }

  private unique(
    rows: ContextRow[],
    idKey: keyof ContextRow,
    codeKey: keyof ContextRow,
    nameKey: keyof ContextRow,
    parentKey?: keyof ContextRow,
  ): Record<string, JsonValue>[] {
    const values = new Map<string, Record<string, JsonValue>>();
    for (const row of rows) {
      const id = row[idKey];
      if (typeof id !== 'string') continue;
      values.set(id, {
        id,
        code: String(row[codeKey]),
        name: String(row[nameKey]),
        ...(parentKey && typeof row[parentKey] === 'string'
          ? { branch_id: String(row[parentKey]) }
          : {}),
      });
    }
    return [...values.values()];
  }

  private async assertHierarchy(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    branchId?: string | null,
    warehouseId?: string | null,
    counterId?: string | null,
  ): Promise<void> {
    if ((warehouseId || counterId) && !branchId)
      throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
    if (counterId && !warehouseId)
      throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
    const found = await sql<{ valid: boolean }>`
      SELECT EXISTS(SELECT 1 FROM companies WHERE id=${companyId} AND active=true) AS valid
    `.execute(trx);
    if (!found.rows[0]?.valid)
      throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
    // Lock only selected, non-null masters in parent order. A LEFT JOIN cannot
    // safely row-lock nullable sides; a missing/mismatched active parent is denied.
    const targets = [
      branchId
        ? sql<{
            valid: boolean;
          }>`SELECT true AS valid FROM branches WHERE id=${branchId} AND company_id=${companyId} AND active=true AND deleted_at IS NULL FOR SHARE NOWAIT`
        : null,
      warehouseId
        ? sql<{
            valid: boolean;
          }>`SELECT true AS valid FROM warehouses WHERE id=${warehouseId} AND company_id=${companyId} AND branch_id=${branchId ?? null} AND active=true AND deleted_at IS NULL FOR SHARE NOWAIT`
        : null,
      counterId
        ? sql<{
            valid: boolean;
          }>`SELECT true AS valid FROM counters WHERE id=${counterId} AND company_id=${companyId} AND branch_id=${branchId ?? null} AND default_warehouse_id=${warehouseId ?? null} AND active=true AND deleted_at IS NULL FOR SHARE NOWAIT`
        : null,
    ];
    for (const target of targets)
      if (target && !(await target.execute(trx)).rows[0]?.valid)
        throw new AppError(403, 'AUTH_CONTEXT_INVALID', 'Requested context is not allowed');
  }
}
