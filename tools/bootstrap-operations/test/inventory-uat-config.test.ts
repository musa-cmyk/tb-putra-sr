import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { Database } from '@tbpsr/database';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import {
  config,
  uatFixture,
  checkerTestDatabase,
} from '../../bootstrap-uat-checker/test/fixtures.js';
import { bootstrapOperations } from '../src/bootstrap.js';
import {
  assertLocalInventoryUatConfig,
  bootstrapInventoryUatConfig,
  INVENTORY_UAT_CONFIG,
  INVENTORY_UAT_CONFIG_ACTION,
} from '../src/inventory-uat-config.js';

describe('F2-A explicit local inventory configuration boundary', () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
  }, 60000);
  afterAll(async () => close?.());
  async function fixture() {
    const f = await uatFixture(db);
    const source = await bootstrapOperations(db, config, {
      companyCode: f.input.companyCode,
      actorUsername: f.input.administratorUsername,
      branchCode: 'MAIN',
      branchName: 'Fixture branch',
      branchAddress: {},
      warehouseCode: 'SOURCE',
      warehouseName: 'Fixture source',
      warehouseAddress: {},
      stockLocationCode: 'SOURCE-STOCK',
      stockLocationName: 'Fixture stock',
    });
    return {
      ...f,
      source,
      input: { companyCode: f.input.companyCode, actorUsername: f.input.administratorUsername },
    };
  }
  const run = (f: Awaited<ReturnType<typeof fixture>>) =>
    bootstrapInventoryUatConfig(db, config, f.input);
  async function footprint(company: string) {
    return (
      await sql<{
        warehouses: number;
        locations: number;
        reasons: number;
        audits: number;
        outbox: number;
        markers: number;
        balances: number;
        ledger: number;
        active_sessions: number;
      }>`SELECT (SELECT count(*)::int FROM warehouses WHERE company_id=${company}) AS warehouses,
       (SELECT count(*)::int FROM stock_locations WHERE company_id=${company}) AS locations,
       (SELECT count(*)::int FROM reason_codes WHERE company_id=${company}) AS reasons,
       (SELECT count(*)::int FROM audit_logs WHERE company_id=${company}) AS audits,
       (SELECT count(*)::int FROM outbox_events WHERE company_id=${company}) AS outbox,
       (SELECT count(*)::int FROM idempotency_keys WHERE company_id=${company}) AS markers,
       (SELECT count(*)::int FROM stock_balances WHERE company_id=${company}) AS balances,
       (SELECT count(*)::int FROM inventory_ledger WHERE company_id=${company}) AS ledger,
       (SELECT count(*)::int FROM user_sessions WHERE company_id=${company} AND status='ACTIVE') AS active_sessions`.execute(
        db,
      )
    ).rows[0]!;
  }

  it.each([
    { appEnv: 'production', databaseUrl: config.databaseUrl },
    { appEnv: 'test', databaseUrl: config.databaseUrl },
    { appEnv: '', databaseUrl: config.databaseUrl },
    { appEnv: 'development', nodeEnv: 'production', databaseUrl: config.databaseUrl },
    { appEnv: 'development', databaseUrl: 'postgresql://remote.example/tenant' },
    { appEnv: 'development', databaseUrl: 'https://localhost/tenant' },
    { appEnv: 'development', databaseUrl: '' },
  ])(
    'rejects non-local/non-development configuration case %# before database access',
    async (candidate) => {
      expect(() => assertLocalInventoryUatConfig(candidate)).toThrow();
      await expect(
        bootstrapInventoryUatConfig(db, candidate, {
          companyCode: 'MISSING',
          actorUsername: 'MISSING',
        }),
      ).rejects.toThrow();
    },
  );

  it('creates exactly one destination warehouse/location and one canonical INVENTORY reason, atomically with evidence', async () => {
    const f = await fixture(),
      before = await footprint(f.actor.companyId),
      result = await run(f);
    expect(result).toMatchObject({
      ...f.source,
      replayed: false,
      created: ['warehouse', 'stock_location', 'reason_code'],
    });
    expect(result.destination_warehouse_id).not.toBe(f.source.warehouse_id);
    const rows = (
      await sql<{
        branch: string;
        warehouse: string;
        location_type: string;
        active: boolean;
        sellable: boolean;
        module: string;
        requires_note: boolean;
        requires_attachment: boolean;
        same_transaction: boolean;
      }>`SELECT w.branch_id AS branch,l.warehouse_id AS warehouse,l.location_type,l.active,l.sellable,
        r.module,r.requires_note,r.requires_attachment,(w.xmin=l.xmin AND l.xmin=r.xmin AND r.xmin=a.xmin AND a.xmin=o.xmin AND o.xmin=i.xmin) AS same_transaction
       FROM warehouses w JOIN stock_locations l ON l.company_id=w.company_id AND l.warehouse_id=w.id
       JOIN reason_codes r ON r.company_id=w.company_id AND r.id=${result.reason_code_id}
       JOIN audit_logs a ON a.company_id=w.company_id AND a.action=${INVENTORY_UAT_CONFIG_ACTION}
       JOIN outbox_events o ON o.company_id=w.company_id AND o.event_type=${INVENTORY_UAT_CONFIG_ACTION}
       JOIN idempotency_keys i ON i.company_id=w.company_id AND i.scope='LOCAL_UAT_INVENTORY_CONFIG'
       WHERE w.id=${result.destination_warehouse_id} AND l.id=${result.destination_stock_location_id}`.execute(
        db,
      )
    ).rows;
    expect(rows).toEqual([
      {
        branch: f.source.branch_id,
        warehouse: result.destination_warehouse_id,
        location_type: 'WAREHOUSE',
        active: true,
        sellable: true,
        module: 'INVENTORY',
        requires_note: false,
        requires_attachment: false,
        same_transaction: true,
      },
    ]);
    const after = await footprint(f.actor.companyId);
    expect(after).toEqual({
      ...before,
      warehouses: before.warehouses + 1,
      locations: before.locations + 1,
      reasons: before.reasons + 1,
      audits: before.audits + 1,
      outbox: before.outbox + 1,
      markers: before.markers + 1,
    });
  });

  it('replays without duplicate evidence, mutation, stock or session revocation', async () => {
    const f = await fixture(),
      result = await run(f),
      before = await footprint(f.actor.companyId);
    expect(await run(f)).toEqual({ ...result, replayed: true });
    expect(await footprint(f.actor.companyId)).toEqual(before);
    expect((await f.auth.validateAccessToken(f.token, randomUUID())).userId).toBe(f.actor.userId);
  });

  it('adopts an exact existing fixture without replacing historical identity or rows', async () => {
    const f = await fixture();
    const warehouse = randomUUID(),
      location = randomUUID(),
      reason = randomUUID();
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,allow_sales_issue,created_by)
      VALUES(${warehouse},${f.actor.companyId},${f.source.branch_id},${INVENTORY_UAT_CONFIG.warehouseCode},
      ${INVENTORY_UAT_CONFIG.warehouseName},'{}',false,${f.actor.userId})`.execute(db);
    await sql`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by)
      VALUES(${location},${f.actor.companyId},${f.source.branch_id},${warehouse},'WAREHOUSE',
      ${INVENTORY_UAT_CONFIG.locationCode},${INVENTORY_UAT_CONFIG.locationName},true,${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${reason},${f.actor.companyId},'INVENTORY',${INVENTORY_UAT_CONFIG.reasonCode},
      ${INVENTORY_UAT_CONFIG.reasonName},${f.actor.userId})`.execute(db);
    const before = await footprint(f.actor.companyId),
      result = await run(f);
    expect(result).toMatchObject({
      destination_warehouse_id: warehouse,
      destination_stock_location_id: location,
      reason_code_id: reason,
      created: [],
    });
    expect(await footprint(f.actor.companyId)).toEqual({
      ...before,
      audits: before.audits + 1,
      outbox: before.outbox + 1,
      markers: before.markers + 1,
    });
  });

  it.each([
    'inactive warehouse',
    'wrong location ownership',
    'wrong reason module',
    'requires attachment',
    'case collision',
    'deleted reason',
    'noncanonical code',
  ])('fails closed on %s without repairing history', async (kind) => {
    const f = await fixture(),
      result = await run(f);
    if (kind === 'inactive warehouse')
      await sql`UPDATE warehouses SET active=false WHERE id=${result.destination_warehouse_id}`.execute(
        db,
      );
    if (kind === 'wrong location ownership')
      await sql`UPDATE stock_locations SET warehouse_id=${f.source.warehouse_id} WHERE id=${result.destination_stock_location_id}`.execute(
        db,
      );
    if (kind === 'wrong reason module')
      await sql`UPDATE reason_codes SET module='SALES' WHERE id=${result.reason_code_id}`.execute(
        db,
      );
    if (kind === 'requires attachment')
      await sql`UPDATE reason_codes SET requires_attachment=true WHERE id=${result.reason_code_id}`.execute(
        db,
      );
    if (kind === 'case collision')
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
        VALUES(${randomUUID()},${f.actor.companyId},'INVENTORY','uat-f2a',${INVENTORY_UAT_CONFIG.reasonName},${f.actor.userId})`.execute(
        db,
      );
    if (kind === 'deleted reason')
      await sql`UPDATE reason_codes SET deleted_at=now() WHERE id=${result.reason_code_id}`.execute(
        db,
      );
    if (kind === 'noncanonical code')
      await sql`UPDATE reason_codes SET code='uat-f2a' WHERE id=${result.reason_code_id}`.execute(
        db,
      );
    const before = await footprint(f.actor.companyId);
    await expect(run(f)).rejects.toThrow('Conflicting inventory UAT configuration');
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });

  it('rejects conflict before first configuration without partial destination creation', async () => {
    const f = await fixture();
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by) VALUES
      (${randomUUID()},${f.actor.companyId},'INVENTORY',${INVENTORY_UAT_CONFIG.reasonCode},'Other owner configuration',${f.actor.userId})`.execute(
      db,
    );
    const before = await footprint(f.actor.companyId);
    await expect(run(f)).rejects.toThrow('Conflicting inventory UAT configuration');
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });

  it('rejects missing source bootstrap, inactive branch and wrong-company hierarchy', async () => {
    const f = await fixture();
    await sql`UPDATE branches SET active=false WHERE id=${f.source.branch_id}`.execute(db);
    await expect(run(f)).rejects.toThrow('source hierarchy');
    await sql`UPDATE branches SET active=true WHERE id=${f.source.branch_id}`.execute(db);
    const other = await fixture();
    await sql`UPDATE idempotency_keys SET response_json=${JSON.stringify({ ...f.source, branch_id: other.source.branch_id })}::jsonb
      WHERE company_id=${f.actor.companyId} AND scope='BOOTSTRAP_OPERATIONS'`.execute(db);
    await expect(run(f)).rejects.toThrow('source hierarchy');
    await sql`DELETE FROM idempotency_keys WHERE company_id=${f.actor.companyId} AND scope='BOOTSTRAP_OPERATIONS'`.execute(
      db,
    );
    await expect(run(f)).rejects.toThrow('Existing approved operations bootstrap');
  });

  it('requires a usable protected administrator and preserves unrelated company data', async () => {
    const f = await fixture(),
      other = await fixture(),
      before = await footprint(other.actor.companyId);
    await expect(
      bootstrapInventoryUatConfig(db, config, {
        ...f.input,
        actorUsername: f.input.actorUsername + '-missing',
      }),
    ).rejects.toThrow('usable SYSTEM_ADMIN');
    await run(f);
    expect(await footprint(other.actor.companyId)).toEqual(before);
  });

  it('respects branch DENY even with a protected administrator COMPANY ALLOW', async () => {
    const f = await fixture();
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
      VALUES(${f.actor.companyId},${f.actor.userId},'BRANCH',${f.source.branch_id},'DENY',${f.actor.userId})`.execute(
      db,
    );
    const before = await footprint(f.actor.companyId);
    await expect(run(f)).rejects.toThrow('Explicit DENY');
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });

  (process.env.UAT_POSTGRES_URL ? it : it.skip)(
    'concurrent native invocations commit one configuration and one replay',
    async () => {
      const f = await fixture(),
        before = await footprint(f.actor.companyId);
      const results = await Promise.all([run(f), run(f)]);
      expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(results[0]?.destination_warehouse_id).toBe(results[1]?.destination_warehouse_id);
      expect(await footprint(f.actor.companyId)).toEqual({
        ...before,
        warehouses: before.warehouses + 1,
        locations: before.locations + 1,
        reasons: before.reasons + 1,
        audits: before.audits + 1,
        outbox: before.outbox + 1,
        markers: before.markers + 1,
      });
    },
  );

  it('rolls back destination, reason, audit and marker if transactional outbox fails', async () => {
    const f = await fixture(),
      before = await footprint(f.actor.companyId);
    await sql`CREATE FUNCTION fail_inventory_uat_config_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type='bootstrap.uat_inventory_config.completed' THEN
      RAISE EXCEPTION 'injected inventory configuration outbox failure'; END IF; RETURN NEW; END; $$`.execute(
      db,
    );
    await sql`CREATE TRIGGER fail_inventory_uat_config_trigger BEFORE INSERT ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION fail_inventory_uat_config_outbox()`.execute(db);
    try {
      await expect(run(f)).rejects.toThrow('injected inventory configuration outbox failure');
    } finally {
      await sql`DROP TRIGGER fail_inventory_uat_config_trigger ON outbox_events`.execute(db);
      await sql`DROP FUNCTION fail_inventory_uat_config_outbox()`.execute(db);
    }
    expect(await footprint(f.actor.companyId)).toEqual(before);
  });

  it('CLI rejects implicit/default development and production before connecting, with sanitized output', () => {
    for (const appEnv of ['', 'production']) {
      const result = spawnSync(
        process.execPath,
        [
          'node_modules/tsx/dist/cli.mjs',
          'tools/bootstrap-operations/src/inventory-uat-config.cli.ts',
        ],
        {
          encoding: 'utf8',
          timeout: 15000,
          env: { ...process.env, APP_ENV: appEnv, DATABASE_URL: config.databaseUrl },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'Explicit inventory UAT configuration failed; verify local target, approved hierarchy, authority and configuration conflicts.\n',
      );
    }
  }, 40000); // Two separately bounded 15s CLI processes plus instrumented startup.

  (process.env.RUN_UAT_CLI === 'true' && process.env.UAT_POSTGRES_URL ? it : it.skip)(
    'supported CLI creates then replays against disposable native PostgreSQL',
    async () => {
      const f = await fixture();
      const invoke = () =>
        spawnSync(
          process.execPath,
          [
            'node_modules/tsx/dist/cli.mjs',
            'tools/bootstrap-operations/src/inventory-uat-config.cli.ts',
          ],
          {
            encoding: 'utf8',
            timeout: 30000,
            env: {
              ...process.env,
              APP_ENV: 'development',
              NODE_ENV: 'test',
              DATABASE_URL: process.env.UAT_POSTGRES_URL,
              OPERATIONS_BOOTSTRAP_COMPANY_CODE: f.input.companyCode,
              OPERATIONS_BOOTSTRAP_ACTOR_USERNAME: f.input.actorUsername,
            },
          },
        );
      const first = invoke();
      expect(first.status).toBe(0);
      expect(first.stdout).toContain('"replayed":false');
      const before = await footprint(f.actor.companyId),
        replay = invoke();
      expect(replay.status).toBe(0);
      expect(replay.stdout).toContain('"replayed":true');
      expect(await footprint(f.actor.companyId)).toEqual(before);
    },
    60000,
  );
});
