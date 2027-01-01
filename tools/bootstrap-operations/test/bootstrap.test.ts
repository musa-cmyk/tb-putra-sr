import type { Database } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapTenant } from '../../bootstrap-tenant/src/bootstrap.js';
import { bootstrapOperations, type OperationsBootstrapInput } from '../src/bootstrap.js';

const tenantConfig = {
  appEnv: 'test',
  password: {
    pepperId: 'operations-bootstrap-test-v1',
    pepper: 'operations-bootstrap-test-pepper-is-long-enough',
  },
} as const;

const operationsConfig = { appEnv: 'test' } as const;

function tenantInput(companyCode: string, administratorUsername: string) {
  return {
    companyCode,
    companyName: `${companyCode} Company`,
    administratorUsername,
    administratorEmail: `${administratorUsername}@example.test`,
    administratorPassword: 'operations-bootstrap-test-password',
    operationsHostname: `${companyCode.toLowerCase().replaceAll('_', '-')}.example.test`,
  };
}

function operationsInput(
  companyCode: string,
  actorUsername: string,
  suffix: string,
): OperationsBootstrapInput {
  return {
    companyCode,
    branchCode: `BR_${suffix}`,
    branchName: `Branch ${suffix}`,
    branchAddress: { street: `Branch Street ${suffix}`, city: 'Jakarta' },
    warehouseCode: `WH_${suffix}`,
    warehouseName: `Warehouse ${suffix}`,
    warehouseAddress: { street: `Warehouse Street ${suffix}`, city: 'Jakarta' },
    stockLocationCode: `LOC_${suffix}`,
    stockLocationName: `Warehouse Location ${suffix}`,
    actorUsername,
  };
}

describe('STG-2 minimum operational bootstrap', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
  }, 60_000);

  afterAll(async () => close());

  it('creates one owned branch, warehouse, and sellable WAREHOUSE location without stock effects', async () => {
    const tenant = tenantInput('OPS_CLEAN', 'ops-clean-admin');
    const seeded = await bootstrapTenant(db, tenantConfig, tenant);
    const input = operationsInput(tenant.companyCode, tenant.administratorUsername, 'CLEAN');

    const result = await bootstrapOperations(db, operationsConfig, input);

    expect(result).toMatchObject({ company_id: seeded.company_id, replayed: false });
    const hierarchy = await sql<{
      branch_company_id: string;
      warehouse_company_id: string;
      warehouse_branch_id: string;
      location_company_id: string;
      location_branch_id: string;
      location_warehouse_id: string;
      location_type: string;
      sellable: boolean;
      active: boolean;
      branch_created_by: string;
      branch_updated_by: string;
      warehouse_created_by: string;
      warehouse_updated_by: string;
      location_created_by: string;
      location_updated_by: string;
      counters: number;
      balances: number;
      ledger: number;
    }>`
      SELECT
        branch.company_id AS branch_company_id,
        warehouse.company_id AS warehouse_company_id,
        warehouse.branch_id AS warehouse_branch_id,
        location.company_id AS location_company_id,
        location.branch_id AS location_branch_id,
        location.warehouse_id AS location_warehouse_id,
        location.location_type,location.sellable,location.active,
        branch.created_by AS branch_created_by,branch.updated_by AS branch_updated_by,
        warehouse.created_by AS warehouse_created_by,warehouse.updated_by AS warehouse_updated_by,
        location.created_by AS location_created_by,location.updated_by AS location_updated_by,
        (SELECT count(*)::int FROM counters WHERE company_id=${seeded.company_id}) AS counters,
        (SELECT count(*)::int FROM stock_balances WHERE company_id=${seeded.company_id}) AS balances,
        (SELECT count(*)::int FROM inventory_ledger WHERE company_id=${seeded.company_id}) AS ledger
      FROM branches branch
      JOIN warehouses warehouse
        ON warehouse.company_id=branch.company_id AND warehouse.branch_id=branch.id
      JOIN stock_locations location
        ON location.company_id=warehouse.company_id AND location.branch_id=branch.id
       AND location.warehouse_id=warehouse.id
      WHERE branch.id=${result.branch_id} AND warehouse.id=${result.warehouse_id}
        AND location.id=${result.stock_location_id}
    `.execute(db);
    expect(hierarchy.rows[0]).toEqual({
      branch_company_id: seeded.company_id,
      warehouse_company_id: seeded.company_id,
      warehouse_branch_id: result.branch_id,
      location_company_id: seeded.company_id,
      location_branch_id: result.branch_id,
      location_warehouse_id: result.warehouse_id,
      location_type: 'WAREHOUSE',
      sellable: true,
      active: true,
      branch_created_by: result.actor_user_id,
      branch_updated_by: result.actor_user_id,
      warehouse_created_by: result.actor_user_id,
      warehouse_updated_by: result.actor_user_id,
      location_created_by: result.actor_user_id,
      location_updated_by: result.actor_user_id,
      counters: 0,
      balances: 0,
      ledger: 0,
    });
  });

  it('returns the original hierarchy for an exact replay and rejects a changed request', async () => {
    const tenant = tenantInput('OPS_REPLAY', 'ops-replay-admin');
    await bootstrapTenant(db, tenantConfig, tenant);
    const input = operationsInput(tenant.companyCode, tenant.administratorUsername, 'REPLAY');

    const created = await bootstrapOperations(db, operationsConfig, input);
    const replayed = await bootstrapOperations(db, operationsConfig, input);
    expect(replayed).toEqual({ ...created, replayed: true });
    // PUB-MAP-01: an address that the owner corrected in the app does not stop the next start.
    await sql`UPDATE branches SET address_json='{"line1":"Jalan Uji"}'::jsonb WHERE id=${created.branch_id}`.execute(
      db,
    );
    await expect(bootstrapOperations(db, operationsConfig, input)).resolves.toEqual({
      ...created,
      replayed: true,
    });

    await expect(
      bootstrapOperations(db, operationsConfig, {
        ...input,
        warehouseName: 'Conflicting warehouse name',
      }),
    ).rejects.toThrow('conflicts with the original approved input');

    const counts = await sql<{ branches: number; warehouses: number; locations: number }>`
      SELECT
        (SELECT count(*)::int FROM branches WHERE company_id=${created.company_id}) AS branches,
        (SELECT count(*)::int FROM warehouses WHERE company_id=${created.company_id}) AS warehouses,
        (SELECT count(*)::int FROM stock_locations WHERE company_id=${created.company_id}) AS locations
    `.execute(db);
    expect(counts.rows[0]).toEqual({ branches: 1, warehouses: 1, locations: 1 });
  });

  it('rejects a missing company and a SYSTEM_ADMIN from another company', async () => {
    const missingInput = operationsInput('OPS_MISSING', 'missing-admin', 'MISSING');
    await expect(bootstrapOperations(db, operationsConfig, missingInput)).rejects.toThrow(
      'Target company was not found',
    );

    const target = tenantInput('OPS_TARGET', 'ops-target-admin');
    const other = tenantInput('OPS_OTHER', 'ops-other-admin');
    await bootstrapTenant(db, tenantConfig, target);
    await bootstrapTenant(db, tenantConfig, other);
    await expect(
      bootstrapOperations(
        db,
        operationsConfig,
        operationsInput(target.companyCode, other.administratorUsername, 'WRONG_ACTOR'),
      ),
    ).rejects.toThrow('usable SYSTEM_ADMIN');
  });

  it('rejects a missing or non-SYSTEM_ADMIN actor in the target company', async () => {
    const tenant = tenantInput('OPS_ACTOR', 'ops-actor-admin');
    const seeded = await bootstrapTenant(db, tenantConfig, tenant);
    await sql`
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES('40000000-0000-4000-8000-000000000001',${seeded.company_id},'ordinary-actor',
        'ACTIVE',true,${seeded.administrator_user_id})
    `.execute(db);

    await expect(
      bootstrapOperations(
        db,
        operationsConfig,
        operationsInput(tenant.companyCode, 'missing-actor', 'MISSING_ACTOR'),
      ),
    ).rejects.toThrow('usable SYSTEM_ADMIN');
    await expect(
      bootstrapOperations(
        db,
        operationsConfig,
        operationsInput(tenant.companyCode, 'ordinary-actor', 'WRONG_ROLE'),
      ),
    ).rejects.toThrow('usable SYSTEM_ADMIN');
  });

  it('writes one audit and outbox record and binds permanent idempotency evidence', async () => {
    const tenant = tenantInput('OPS_EVIDENCE', 'ops-evidence-admin');
    await bootstrapTenant(db, tenantConfig, tenant);
    const created = await bootstrapOperations(
      db,
      operationsConfig,
      operationsInput(tenant.companyCode, tenant.administratorUsername, 'EVIDENCE'),
    );

    const evidence = await sql<{
      audits: number;
      events: number;
      idempotency: number;
      actor: string | null;
      seed_class: string | null;
    }>`
      SELECT
        (SELECT count(*)::int FROM audit_logs
          WHERE company_id=${created.company_id} AND action='bootstrap.operations.created'
            AND entity_id=${created.branch_id}) AS audits,
        (SELECT count(*)::int FROM outbox_events
          WHERE company_id=${created.company_id} AND event_type='bootstrap.operations.created'
            AND aggregate_id=${created.branch_id}) AS events,
        (SELECT count(*)::int FROM idempotency_keys
          WHERE company_id=${created.company_id} AND scope='BOOTSTRAP_OPERATIONS'
            AND key_value='minimum-f2a-structure-v1' AND expires_at='infinity') AS idempotency,
        (SELECT actor_user_id::text FROM audit_logs
          WHERE company_id=${created.company_id} AND action='bootstrap.operations.created'
          LIMIT 1) AS actor,
        (SELECT payload_json->>'seed_class' FROM outbox_events
          WHERE company_id=${created.company_id} AND event_type='bootstrap.operations.created'
          LIMIT 1) AS seed_class
    `.execute(db);
    expect(evidence.rows[0]).toEqual({
      audits: 1,
      events: 1,
      idempotency: 1,
      actor: created.actor_user_id,
      seed_class: 'BUSINESS_SEED',
    });
  });

  it('rolls back the entire hierarchy and evidence when outbox persistence fails', async () => {
    const tenant = tenantInput('OPS_ROLLBACK', 'ops-rollback-admin');
    const seeded = await bootstrapTenant(db, tenantConfig, tenant);
    await sql`
      CREATE OR REPLACE FUNCTION fail_operations_bootstrap_outbox() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_type='bootstrap.operations.created' THEN
          RAISE EXCEPTION 'injected operations bootstrap outbox failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `.execute(db);
    await sql`
      CREATE TRIGGER fail_operations_bootstrap_outbox_trigger
      BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION fail_operations_bootstrap_outbox()
    `.execute(db);
    try {
      await expect(
        bootstrapOperations(
          db,
          operationsConfig,
          operationsInput(tenant.companyCode, tenant.administratorUsername, 'ROLLBACK'),
        ),
      ).rejects.toThrow('injected operations bootstrap outbox failure');
    } finally {
      await sql`DROP TRIGGER fail_operations_bootstrap_outbox_trigger ON outbox_events`.execute(db);
      await sql`DROP FUNCTION fail_operations_bootstrap_outbox()`.execute(db);
    }

    const remaining = await sql<{
      branches: number;
      warehouses: number;
      locations: number;
      audits: number;
      idempotency: number;
    }>`
      SELECT
        (SELECT count(*)::int FROM branches WHERE company_id=${seeded.company_id}) AS branches,
        (SELECT count(*)::int FROM warehouses WHERE company_id=${seeded.company_id}) AS warehouses,
        (SELECT count(*)::int FROM stock_locations WHERE company_id=${seeded.company_id}) AS locations,
        (SELECT count(*)::int FROM audit_logs WHERE company_id=${seeded.company_id}
          AND action='bootstrap.operations.created') AS audits,
        (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${seeded.company_id}
          AND scope='BOOTSTRAP_OPERATIONS') AS idempotency
    `.execute(db);
    expect(remaining.rows[0]).toEqual({
      branches: 0,
      warehouses: 0,
      locations: 0,
      audits: 0,
      idempotency: 0,
    });
  });

  it('rejects production invocation before any write', async () => {
    await expect(
      bootstrapOperations(
        db,
        { appEnv: 'production' },
        operationsInput('OPS_PRODUCTION', 'production-admin', 'PRODUCTION'),
      ),
    ).rejects.toThrow('Production operations bootstrap is not approved');
  });
});
