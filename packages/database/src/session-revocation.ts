import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from './types.js';
import type { appendAuditLog, appendOutboxEvent } from './control-plane.js';

interface SessionRevocationInput {
  actor: { companyId: string; userId: string; requestId: string };
  userId: string;
  reason: string;
  // Internal transaction policy, never populated from an HTTP body. The default
  // preserves existing wait behavior; IAM-06 must not wait while holding its target.
  sessionLock?: 'NOWAIT';
}

export async function revokeAffectedUserSessions(
  trx: Transaction<DatabaseSchema>,
  audit: { append: typeof appendAuditLog },
  outbox: { append: typeof appendOutboxEvent },
  input: SessionRevocationInput,
): Promise<string[]> {
  const sessions = await sql<{ id: string; security_epoch: number; version_no: number }>`
    SELECT id, security_epoch, version_no
    FROM user_sessions
    WHERE company_id=${input.actor.companyId} AND user_id=${input.userId} AND status='ACTIVE'
    FOR UPDATE${input.sessionLock === 'NOWAIT' ? sql` NOWAIT` : sql``}
  `.execute(trx);

  for (const session of sessions.rows) {
    await sql`
      UPDATE user_sessions SET
        status='REVOKED', revoked_at=now(), revoked_by=${input.actor.userId},
        revocation_reason=${input.reason}, security_epoch=security_epoch+1,
        version_no=version_no+1, updated_at=now(), updated_by=${input.actor.userId}
      WHERE id=${session.id} AND company_id=${input.actor.companyId} AND status='ACTIVE'
    `.execute(trx);
    await sql`
      UPDATE refresh_token_families SET
        status='REVOKED', revoked_at=now(), revoked_by=${input.actor.userId},
        revocation_reason=${input.reason}, version_no=version_no+1,
        updated_at=now(), updated_by=${input.actor.userId}
      WHERE user_session_id=${session.id} AND company_id=${input.actor.companyId}
        AND status='ACTIVE'
    `.execute(trx);
    await sql`
      UPDATE refresh_tokens SET
        revoked_at=COALESCE(revoked_at, now()),
        revocation_reason=COALESCE(revocation_reason, ${input.reason}),
        retry_token_ciphertext=NULL, retry_encryption_key_id=NULL,
        retry_recoverable_until=NULL,
        version_no=version_no+CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END,
        updated_at=now()
      WHERE company_id=${input.actor.companyId}
        AND refresh_token_family_id IN (
          SELECT id FROM refresh_token_families
          WHERE user_session_id=${session.id} AND company_id=${input.actor.companyId}
        )
    `.execute(trx);
    await audit.append(trx, {
      companyId: input.actor.companyId,
      actorUserId: input.actor.userId,
      actorType: 'USER',
      action: 'auth.session.revoked',
      entityType: 'user_session',
      entityId: session.id,
      requestId: input.actor.requestId,
      before: {
        status: 'ACTIVE',
        security_epoch: session.security_epoch,
        version_no: session.version_no,
      },
      after: {
        status: 'REVOKED',
        revocation_reason: input.reason,
        security_epoch: session.security_epoch + 1,
        version_no: session.version_no + 1,
      },
    });
    await outbox.append(trx, {
      companyId: input.actor.companyId,
      aggregateType: 'user_session',
      aggregateId: session.id,
      eventType: 'security.session.revoked',
      requestId: input.actor.requestId,
      payload: {
        user_id: input.userId,
        revocation_reason: input.reason,
      },
    });
  }

  return sessions.rows.map((session) => session.id);
}

// An older built workspace package silently ignores unknown input fields. Callers
// requiring NOWAIT must verify this implementation capability before invoking it.
Object.defineProperty(revokeAffectedUserSessions, 'sessionLockProtocol', {
  value: 1,
  writable: false,
  configurable: false,
});
