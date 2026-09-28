import { loadWorkerConfig } from '@tbpsr/config';
import {
  createDatabase,
  createMigrationVerifier,
  createPool,
  type Database,
} from '@tbpsr/database';
import { logger } from '@tbpsr/observability';
import { sql } from 'kysely';
import { ApprovalExpirationService } from './approval-expiration.js';
import {
  createWorkerLifecycle,
  installWorkerSignalHandlers,
  type WorkerLifecycle,
  type WorkerLifecycleOptions,
  type WorkerSignalSource,
} from './worker-lifecycle.js';
import { createWorkerHealthServer } from './worker-health.js';

export async function runMaintenanceOnce(db: Database): Promise<Record<string, number>> {
  const auth = await db.transaction().execute(async (trx) => {
    const sessions = await sql<{ id: string }>`
      UPDATE user_sessions SET status='REVOKED', revoked_at=now(), revocation_reason='SESSION_EXPIRED',
        security_epoch=security_epoch+1, version_no=version_no+1, updated_at=now()
      WHERE status='ACTIVE' AND (idle_expires_at<=now() OR absolute_expires_at<=now())
      RETURNING id
    `.execute(trx);
    const families = await sql<{ id: string }>`
      UPDATE refresh_token_families f SET status='REVOKED', revoked_at=now(), revocation_reason='SESSION_EXPIRED',
        version_no=f.version_no+1, updated_at=now()
      FROM user_sessions s WHERE f.user_session_id=s.id AND f.status='ACTIVE' AND s.status<>'ACTIVE'
      RETURNING f.id
    `.execute(trx);
    const tokens = await sql<{ id: string }>`
      UPDATE refresh_tokens SET revoked_at=COALESCE(revoked_at,now()),
        revocation_reason=COALESCE(revocation_reason,'SESSION_EXPIRED'), retry_token_ciphertext=NULL,
        retry_encryption_key_id=NULL, retry_recoverable_until=NULL,
        version_no=version_no+CASE WHEN revoked_at IS NULL THEN 1 ELSE 0 END, updated_at=now()
      WHERE refresh_token_family_id IN (SELECT id FROM refresh_token_families WHERE status<>'ACTIVE')
        AND (revoked_at IS NULL OR retry_token_ciphertext IS NOT NULL)
      RETURNING id
    `.execute(trx);
    const retrySecrets = await sql<{ id: string }>`
      UPDATE refresh_tokens SET retry_token_ciphertext=NULL, retry_encryption_key_id=NULL,
        retry_recoverable_until=NULL, version_no=version_no+1, updated_at=now()
      WHERE retry_token_ciphertext IS NOT NULL AND retry_recoverable_until<=now()
      RETURNING id
    `.execute(trx);
    const challenges = await sql<{ id: string }>`
      UPDATE auth_challenges SET status='EXPIRED', version_no=version_no+1, updated_at=now()
      WHERE status='PENDING' AND expires_at<=now() RETURNING id
    `.execute(trx);
    const pendingFactors = await sql<{ id: string }>`
      UPDATE user_mfa_factors f SET status='REVOKED', revoked_at=now(), revoked_by=f.user_id,
        revocation_reason='ENROLLMENT_EXPIRED', version_no=f.version_no+1, updated_at=now(),
        updated_by=f.user_id
      FROM auth_challenges ch
      WHERE ch.user_mfa_factor_id=f.id AND ch.purpose='MFA_ENROLLMENT'
        AND ch.status='EXPIRED' AND f.status='PENDING'
      RETURNING f.id
    `.execute(trx);
    const idempotency = await sql<{
      id: string;
    }>`DELETE FROM idempotency_keys WHERE expires_at<=now() RETURNING id`.execute(trx);
    return {
      sessions_expired: sessions.rows.length,
      families_revoked: families.rows.length,
      tokens_revoked: tokens.rows.length,
      retry_secrets_erased: retrySecrets.rows.length,
      challenges_expired: challenges.rows.length,
      pending_factors_revoked: pendingFactors.rows.length,
      idempotency_keys_purged: idempotency.rows.length,
    };
  });
  const approvals = await new ApprovalExpirationService(db).runBatch();
  return { ...auth, approval_requests_expired: approvals.expired };
}

const workerLogger = {
  info: (details: unknown, message: string) => logger.info(details, message),
  error: (details: { err: unknown }, message: string) => logger.error(details, message),
};

const processSignalSource: WorkerSignalSource = {
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

function createDefaultWorkerRuntime(): WorkerLifecycleOptions {
  const config = loadWorkerConfig();
  const pool = createPool(config.databaseUrl, { max: config.databasePoolMax });
  const db = createDatabase(pool);
  return {
    database: db,
    healthServer: createWorkerHealthServer({
      pool,
      port: config.healthPort,
      verifyMigrations: createMigrationVerifier(),
    }),
    intervalMs: config.maintenanceIntervalMs,
    logger: workerLogger,
    runMaintenance: () => runMaintenanceOnce(db),
  };
}

export async function startWorkerProcess(
  runtimeFactory: () => WorkerLifecycleOptions = createDefaultWorkerRuntime,
  signalSource: WorkerSignalSource = processSignalSource,
): Promise<WorkerLifecycle> {
  let lifecycle: WorkerLifecycle | undefined;
  let disposeSignals: () => void = () => undefined;
  try {
    lifecycle = createWorkerLifecycle(runtimeFactory());
    disposeSignals = installWorkerSignalHandlers(lifecycle, signalSource, (error) => {
      logger.error({ err: error }, 'worker shutdown failed');
      process.exitCode = 1;
    });
    await lifecycle.start();
    return lifecycle;
  } catch (error) {
    disposeSignals();
    if (lifecycle) {
      try {
        await lifecycle.shutdown();
      } catch (cleanupError) {
        logger.error({ err: cleanupError }, 'worker startup cleanup failed');
      }
    }
    throw error;
  }
}

if (process.env.NODE_ENV !== 'test') {
  void startWorkerProcess().catch((error: unknown) => {
    logger.error({ err: error }, 'worker startup failed');
    process.exitCode = 1;
  });
}
