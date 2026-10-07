import { randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  config,
  uatFixture,
  checkerTestDatabase,
} from '../../../../tools/bootstrap-uat-checker/test/fixtures.js';
import { setupUatApprovalPolicies } from '../../src/local-uat/approval-setup.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

describe('F2-A local configuration drift, rollback and F1-A isolation', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
  }, 60000);
  afterAll(async () => close?.());
  async function counts(company: string) {
    return (
      await sql`SELECT
      (SELECT count(*) FROM approval_policies WHERE company_id=${company}) AS policies,
      (SELECT count(*) FROM approval_policy_steps WHERE company_id=${company}) AS steps,
      (SELECT count(*) FROM stock_locations WHERE company_id=${company}) AS locations,
      (SELECT count(*) FROM audit_logs WHERE company_id=${company}) AS audits,
      (SELECT count(*) FROM outbox_events WHERE company_id=${company}) AS events`.execute(db)
    ).rows;
  }
  it('keeps the F1-A policy ceremony and its replay independent from F2-A', async () => {
    const f = await uatFixture(db);
    const first = await setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername);
    const inventory = await setupUatApprovalPolicies(
      db,
      config,
      f.actor,
      f.input.checkerUsername,
      undefined,
      'F2A',
    );
    expect(first.policy_ids).toHaveLength(3);
    expect(inventory.policy_ids).toHaveLength(4);
    const before = await counts(f.actor.companyId);
    expect(await setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername)).toEqual({
      ...first,
      replayed: true,
    });
    expect(
      await setupUatApprovalPolicies(
        db,
        config,
        f.actor,
        f.input.checkerUsername,
        undefined,
        'F2A',
      ),
    ).toEqual({ ...inventory, replayed: true });
    expect(await counts(f.actor.companyId)).toEqual(before);
  });
  it.each(['condition', 'expiration', 'inactive', 'future', 'self-approval'] as const)(
    'stops on %s drift without reconciling or overwriting owner configuration',
    async (drift) => {
      const f = await uatFixture(db);
      const first = await setupUatApprovalPolicies(
        db,
        config,
        f.actor,
        f.input.checkerUsername,
        undefined,
        'F2A',
      );
      const id = first.policy_ids[0]!;
      if (drift === 'condition')
        await sql`UPDATE approval_policies SET condition_json='{"unapproved":"condition"}'::jsonb WHERE id=${id}`.execute(
          db,
        );
      if (drift === 'expiration')
        await sql`UPDATE approval_policies SET expires_after_minutes=30 WHERE id=${id}`.execute(db);
      if (drift === 'inactive')
        await sql`UPDATE approval_policies SET active=false WHERE id=${id}`.execute(db);
      if (drift === 'future')
        await sql`UPDATE approval_policies SET effective_from=now()+interval '1 day' WHERE id=${id}`.execute(
          db,
        );
      if (drift === 'self-approval')
        await sql`UPDATE approval_policy_steps SET allow_self_approval=true WHERE approval_policy_id=${id}`.execute(
          db,
        );
      const before = await counts(f.actor.companyId);
      await expect(
        setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername, undefined, 'F2A'),
      ).rejects.toThrow('Incompatible');
      expect(await counts(f.actor.companyId)).toEqual(before);
    },
  );
  it('rolls back policy/step/custody/evidence/idempotency together when outbox fails', async () => {
    const f = await uatFixture(db);
    const before = await counts(f.actor.companyId);
    const outbox = new OutboxService();
    const failure = vi
      .spyOn(outbox, 'append')
      .mockRejectedValue(new Error('fixture outbox failure'));
    try {
      await expect(
        setupUatApprovalPolicies(
          db,
          config,
          f.actor,
          f.input.checkerUsername,
          { audit: new AuditService(), idempotency: new IdempotencyService(), outbox },
          'F2A',
        ),
      ).rejects.toThrow('fixture outbox failure');
    } finally {
      failure.mockRestore();
    }
    expect(await counts(f.actor.companyId)).toEqual(before);
    expect(
      (
        await sql`SELECT id FROM idempotency_keys WHERE company_id=${f.actor.companyId} AND scope='LOCAL_UAT_INVENTORY_APPROVAL_SETUP'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });
  it('stops on company custody drift instead of silently creating overlapping locations', async () => {
    const f = await uatFixture(db);
    await sql`INSERT INTO stock_locations(id,company_id,location_type,code,name,sellable,active,created_by) VALUES (${randomUUID()},${f.actor.companyId},'IN_TRANSIT','EXISTING','Inactive owner custody',false,false,${f.actor.userId})`.execute(
      db,
    );
    const before = await counts(f.actor.companyId);
    await expect(
      setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername, undefined, 'F2A'),
    ).rejects.toThrow('custody');
    expect(await counts(f.actor.companyId)).toEqual(before);
  });
});
