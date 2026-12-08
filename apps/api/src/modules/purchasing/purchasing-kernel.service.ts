import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AuditService } from '../audit/audit.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { OutboxService } from '../outbox/outbox.service.js';

export type PurchasingTransaction = Transaction<DatabaseSchema>;
export type PurchasingRecord = Record<string, JsonValue>;
export function conflict(message: string): never {
  throw new AppError(409, 'STATE_CONFLICT', message);
}
export function current(row: { version_no: number }, expected: number): void {
  if (row.version_no !== expected)
    throw new AppError(409, 'VERSION_CONFLICT', 'Current document version is required');
}
export function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

@Injectable()
export class PurchasingKernel {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    readonly access: AccessPolicyService,
    readonly idempotency: IdempotencyService,
    readonly audit: AuditService,
    readonly outbox: OutboxService,
  ) {}

  async authorize(
    trx: PurchasingTransaction,
    actor: ActorContext,
    permission: string,
    branchId?: string,
    warehouseId?: string,
  ): Promise<void> {
    const identity =
      await sql`SELECT u.id FROM users u JOIN user_sessions s ON s.company_id=u.company_id AND s.user_id=u.id
      WHERE u.company_id=${actor.companyId} AND u.id=${actor.userId} AND u.active AND u.account_status='ACTIVE' AND u.deleted_at IS NULL
      AND s.id=${actor.sessionId} AND s.status='ACTIVE' AND s.revoked_at IS NULL AND s.security_epoch=${actor.securityEpoch}
      AND s.idle_expires_at>now() AND s.absolute_expires_at>now() FOR SHARE OF u,s`.execute(trx);
    if (!identity.rows.length)
      throw new AppError(
        401,
        'AUTHENTICATION_REQUIRED',
        'Current authenticated session is required',
      );
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Purchasing permission is required');
    if (
      (branchId || warehouseId) &&
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        actor.companyId,
        branchId,
        warehouseId,
      )
    )
      throw new AppError(403, 'SCOPE_FORBIDDEN', 'Purchasing context is outside authority');
  }

  async warehouse(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
  ): Promise<{ branch_id: string }> {
    const result = await sql<{
      branch_id: string;
    }>`SELECT w.branch_id FROM warehouses w JOIN branches b ON b.company_id=w.company_id AND b.id=w.branch_id
      WHERE w.company_id=${actor.companyId} AND w.id=${id} AND w.active AND w.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL FOR SHARE OF w,b`.execute(
      trx,
    );
    if (!result.rows[0])
      throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Active warehouse not found');
    return result.rows[0];
  }

  async reason(
    trx: PurchasingTransaction,
    actor: ActorContext,
    id: string,
    note?: string | null,
    attachmentReference?: string | null,
  ): Promise<void> {
    const result = await sql<{
      requires_note: boolean;
      requires_attachment: boolean;
    }>`SELECT requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId} AND id=${id}
      AND upper(module)='PURCHASING' AND active AND deleted_at IS NULL FOR SHARE`.execute(trx);
    if (!result.rows.length) conflict('An active Purchasing reason is required');
    if (result.rows[0]!.requires_note && !note?.trim())
      throw AppError.validation('notes', 'REASON_NOTE_REQUIRED', 'This reason requires a note');
    // F1-A excludes media/attachments and there is no canonical verification port.
    // A free-text reference or URL must never masquerade as a verified attachment.
    if (result.rows[0]!.requires_attachment) {
      if (!attachmentReference?.trim())
        throw AppError.validation(
          'evidence_reference',
          'REASON_ATTACHMENT_REQUIRED',
          'This reason requires a verified attachment',
        );
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Canonical attachment verification is unavailable',
      );
    }
  }

  async config(
    trx: PurchasingTransaction,
    actor: ActorContext,
    branchId: string,
    key: string,
  ): Promise<JsonValue> {
    const result = await sql<{
      branch_id: string | null;
      value_json: JsonValue;
    }>`SELECT branch_id,value_json FROM purchasing_configurations
      WHERE company_id=${actor.companyId} AND config_key=${key} AND active AND effective_from<=now()
      AND (effective_to IS NULL OR effective_to>now()) AND (branch_id=${branchId} OR branch_id IS NULL) FOR SHARE`.execute(
      trx,
    );
    const branch = result.rows.filter((row) => row.branch_id === branchId);
    const rows = branch.length ? branch : result.rows;
    if (rows.length !== 1) conflict(`No unambiguous effective ${key} configuration applies`);
    return rows[0]!.value_json;
  }

  async command(
    actor: ActorContext,
    permission: string,
    key: string,
    scope: string,
    input: unknown,
    authorize: (trx: PurchasingTransaction) => Promise<void>,
    execute: (trx: PurchasingTransaction) => Promise<PurchasingRecord>,
    // IMP-06: the legacy supplier import runs the same command inside its own commit transaction.
    outer?: PurchasingTransaction,
  ): Promise<PurchasingRecord> {
    const run = async (trx: PurchasingTransaction) => {
      await this.authorize(trx, actor, permission);
      await authorize(trx);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: `F4.${scope}`,
        key,
        requestHash: this.idempotency.requestHash({ actor_id: actor.userId, input }),
      });
      if (claim.replay) return claim.responseJson as PurchasingRecord;
      const result = await execute(trx);
      if (result.__approval_expired === true) {
        await this.idempotency.abandon(trx, claim.id);
        return result;
      }
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: result,
        resourceType: scope,
        ...(typeof result.id === 'string' ? { resourceId: result.id } : {}),
      });
      return result;
    };
    const outcome = outer ? await run(outer) : await this.db.transaction().execute(run);
    if (outcome.__approval_expired === true)
      throw new AppError(409, 'STATE_CONFLICT', 'Approval request has expired');
    return outcome;
  }

  async evidence(
    trx: PurchasingTransaction,
    actor: ActorContext,
    type: string,
    id: string,
    action: string,
    after: JsonValue,
    branchId?: string,
  ): Promise<void> {
    await this.audit.append(trx, {
      companyId: actor.companyId,
      actorUserId: actor.userId,
      actorType: 'USER',
      action,
      entityType: type,
      entityId: id,
      requestId: actor.requestId,
      ...(branchId ? { branchId } : {}),
      after,
    });
    await this.outbox.append(trx, {
      companyId: actor.companyId,
      aggregateType: type,
      aggregateId: id,
      eventType: action,
      requestId: actor.requestId,
      payload: after as PurchasingRecord,
    });
  }
}
