import { randomUUID } from 'node:crypto';
import { createTestDatabase, TEST_IDS } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@tbpsr/database';
import { runMaintenanceOnce } from '../src/main.js';

describe('F0-A auth maintenance worker', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    await sql`INSERT INTO companies(id, code, name) VALUES (${TEST_IDS.company}, 'WORKER', 'Worker Tenant')`.execute(
      db,
    );
    await sql`
      INSERT INTO users(id, company_id, username, account_status, active, created_by)
      VALUES (${TEST_IDS.user}, ${TEST_IDS.company}, 'worker-owner', 'ACTIVE', true, ${TEST_IDS.user})
    `.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('expires session state and erases recoverable refresh ciphertext atomically', async () => {
    const sessionId = randomUUID();
    const familyId = randomUUID();
    const tokenId = randomUUID();
    const challengeId = randomUUID();
    const pendingFactorId = randomUUID();
    const enrollmentChallengeId = randomUUID();
    const idempotencyId = randomUUID();
    await sql`
      INSERT INTO user_sessions(
        id, company_id, user_id, client_type, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, csrf_token_hash, created_by
      ) VALUES (
        ${sessionId}, ${TEST_IDS.company}, ${TEST_IDS.user}, 'OPERATIONS_WEB', now()-interval '2 days',
        now()-interval '2 days', now()-interval '1 hour', now()+interval '2 days', ${'a'.repeat(64)}, ${TEST_IDS.user}
      )
    `.execute(db);
    await sql`
      INSERT INTO refresh_token_families(
        id, company_id, user_session_id, latest_sequence_no, absolute_expires_at, created_by
      ) VALUES (${familyId}, ${TEST_IDS.company}, ${sessionId}, 1, now()+interval '1 day', ${TEST_IDS.user})
    `.execute(db);
    await sql`
      INSERT INTO refresh_tokens(
        id, company_id, refresh_token_family_id, sequence_no, token_hash, token_hash_key_id,
        issued_at, expires_at, retry_token_ciphertext, retry_encryption_key_id, retry_recoverable_until
      ) VALUES (
        ${tokenId}, ${TEST_IDS.company}, ${familyId}, 1, ${'b'.repeat(64)}, 'test',
        now()-interval '1 day', now()+interval '12 hours', ${Buffer.from('encrypted')}, 'test', now()-interval '1 minute'
      )
    `.execute(db);
    await sql`
      INSERT INTO auth_challenges(
        id, company_id, user_id, purpose, challenge_token_hash, challenge_hash_key_id, expires_at, created_at
      ) VALUES (${challengeId}, ${TEST_IDS.company}, ${TEST_IDS.user}, 'LOGIN_MFA', ${'c'.repeat(64)}, 'test', now()-interval '1 minute', now()-interval '10 minutes')
    `.execute(db);
    await sql`
      INSERT INTO user_mfa_factors(
        id,company_id,user_id,factor_type,status,secret_ciphertext,secret_key_id,enrolled_at,created_by
      ) VALUES (
        ${pendingFactorId},${TEST_IDS.company},${TEST_IDS.user},'TOTP','PENDING',
        ${Buffer.from('encrypted')},'test',now()-interval '10 minutes',${TEST_IDS.user}
      )
    `.execute(db);
    await sql`
      INSERT INTO auth_challenges(
        id,company_id,user_id,user_session_id,user_mfa_factor_id,purpose,challenge_token_hash,
        challenge_hash_key_id,expires_at,created_at
      ) VALUES (
        ${enrollmentChallengeId},${TEST_IDS.company},${TEST_IDS.user},${sessionId},${pendingFactorId},
        'MFA_ENROLLMENT',${'e'.repeat(64)},'test',now()-interval '1 minute',
        now()-interval '10 minutes'
      )
    `.execute(db);
    await sql`
      INSERT INTO idempotency_keys(id, company_id, scope, key_value, request_hash, expires_at, created_by)
      VALUES (${idempotencyId}, ${TEST_IDS.company}, 'TEST', 'expired-key', ${'d'.repeat(64)}, now()-interval '1 minute', ${TEST_IDS.user})
    `.execute(db);

    const result = await runMaintenanceOnce(db);
    expect(result).toMatchObject({
      sessions_expired: 1,
      families_revoked: 1,
      tokens_revoked: 1,
      challenges_expired: 2,
      pending_factors_revoked: 1,
      idempotency_keys_purged: 1,
    });
    const state = await sql<{
      session_status: string;
      family_status: string;
      revoked_at: Date | null;
      retry_token_ciphertext: Buffer | null;
      challenge_status: string;
      pending_factor_status: string;
    }>`
      SELECT s.status AS session_status, f.status AS family_status, t.revoked_at,
             t.retry_token_ciphertext, ch.status AS challenge_status,
             pf.status AS pending_factor_status
      FROM user_sessions s
      JOIN refresh_token_families f ON f.user_session_id=s.id
      JOIN refresh_tokens t ON t.refresh_token_family_id=f.id
      JOIN auth_challenges ch ON ch.id=${challengeId}
      JOIN user_mfa_factors pf ON pf.id=${pendingFactorId}
      WHERE s.id=${sessionId}
    `.execute(db);
    expect(state.rows[0]).toMatchObject({
      session_status: 'REVOKED',
      family_status: 'REVOKED',
      challenge_status: 'EXPIRED',
      pending_factor_status: 'REVOKED',
      retry_token_ciphertext: null,
    });
    expect(state.rows[0]?.revoked_at).toBeInstanceOf(Date);
  });
});
