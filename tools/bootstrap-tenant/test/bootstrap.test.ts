import type { Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapTenant, F0A_BOOTSTRAP_PERMISSIONS } from '../src/bootstrap.js';

const config = {
  appEnv: 'test',
  password: {
    pepperId: 'bootstrap-test-v1',
    pepper: 'bootstrap-test-pepper-that-is-long-enough',
  },
} as const;

const input = {
  companyCode: 'BOOTSTRAP_TEST',
  companyName: 'Bootstrap Test Company',
  administratorUsername: 'bootstrap-owner',
  administratorEmail: 'bootstrap-owner@example.test',
  administratorPassword: 'bootstrap-test-password-strong',
  operationsHostname: 'operations.bootstrap.test',
} as const;

describe('F0-A BOOTSTRAP_SEED ceremony', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
  }, 60_000);

  afterAll(async () => close());

  it('is idempotent, bounded to the F0-A permission catalog, audited, and outboxed', async () => {
    const created = await bootstrapTenant(db, config, input);
    const replay = await bootstrapTenant(db, config, input);
    expect(created.replayed).toBe(false);
    expect(replay).toEqual({ ...created, replayed: true });
    const evidence = await sql<{
      companies: number;
      users: number;
      permissions: number;
      audits: number;
      events: number;
    }>`
      SELECT
        (SELECT count(*)::int FROM companies WHERE code=${input.companyCode}) AS companies,
        (SELECT count(*)::int FROM users WHERE company_id=${created.company_id}) AS users,
        (SELECT count(*)::int FROM role_permissions WHERE company_id=${created.company_id}) AS permissions,
        (SELECT count(*)::int FROM audit_logs WHERE company_id=${created.company_id}
          AND action='bootstrap.tenant.created') AS audits,
        (SELECT count(*)::int FROM outbox_events WHERE company_id=${created.company_id}
          AND event_type='bootstrap.tenant.created') AS events
    `.execute(db);
    expect(evidence.rows[0]).toEqual({
      companies: 1,
      users: 1,
      permissions: F0A_BOOTSTRAP_PERMISSIONS.length,
      audits: 1,
      events: 1,
    });
  });

  it('fails closed if the same company code is replayed with different inputs', async () => {
    await expect(
      bootstrapTenant(db, config, { ...input, companyName: 'Conflicting name' }),
    ).rejects.toThrow('does not exactly match');
  });

  it('refuses production execution', async () => {
    await expect(bootstrapTenant(db, { ...config, appEnv: 'production' }, input)).rejects.toThrow(
      'outside F0-A',
    );
  });
});
