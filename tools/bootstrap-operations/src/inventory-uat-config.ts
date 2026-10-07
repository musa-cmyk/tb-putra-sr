import { createHash, randomUUID } from 'node:crypto';
import type { Database } from '@tbpsr/database';
import { appendAuditLog, appendOutboxEvent } from '@tbpsr/database';
import { sql } from 'kysely';
import { z } from 'zod';
import { resolveOperationsBootstrapActor } from './bootstrap.js';

// Closed, opt-in local verification fixtures; never used by application startup.
export const INVENTORY_UAT_CONFIG = {
  warehouseCode: 'UAT-F2A-DEST',
  warehouseName: 'LOCAL UAT F2-A destination warehouse',
  locationCode: 'UAT-F2A-DEST-STOCK',
  locationName: 'LOCAL UAT F2-A destination stock',
  reasonCode: 'UAT-F2A',
  reasonName: 'LOCAL UAT F2-A inventory verification',
} as const;
export const INVENTORY_UAT_CONFIG_ACTION = 'bootstrap.uat_inventory_config.completed';
const scope = 'LOCAL_UAT_INVENTORY_CONFIG';
const key = 'f2a-runtime-config-v1';
const inputSchema = z
  .object({
    companyCode: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Z0-9_.-]+$/),
    actorUsername: z.string().trim().min(1).max(96),
  })
  .strict();
const sourceSchema = z.object({
  company_id: z.uuid(),
  actor_user_id: z.uuid(),
  branch_id: z.uuid(),
  warehouse_id: z.uuid(),
  stock_location_id: z.uuid(),
});
const resultSchema = sourceSchema.extend({
  destination_warehouse_id: z.uuid(),
  destination_stock_location_id: z.uuid(),
  reason_code_id: z.uuid(),
  created: z.array(z.enum(['warehouse', 'stock_location', 'reason_code'])),
});

export function assertLocalInventoryUatConfig(config: {
  appEnv: string;
  databaseUrl: string;
  nodeEnv?: string;
}): void {
  if (config.appEnv !== 'development' || config.nodeEnv === 'production')
    throw new Error('Inventory UAT configuration requires explicit local development');
  let target: URL;
  try {
    target = new URL(config.databaseUrl);
  } catch {
    throw new Error('Inventory UAT configuration requires local PostgreSQL');
  }
  if (
    !['postgres:', 'postgresql:'].includes(target.protocol) ||
    !['postgres', 'localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  )
    throw new Error('Inventory UAT configuration requires local PostgreSQL');
}

/** Supported atomic configuration boundary. No stock, policy or authority writes. */
export async function bootstrapInventoryUatConfig(
  db: Database,
  config: { appEnv: string; databaseUrl: string; nodeEnv?: string },
  supplied: z.input<typeof inputSchema>,
) {
  assertLocalInventoryUatConfig(config);
  const input = inputSchema.parse(supplied);
  return db.transaction().execute(async (trx) => {
    // Shares the original operations bootstrap lock; separate replay boundary.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bootstrap:operations:${input.companyCode}`},0))`.execute(
      trx,
    );
    const company = (
      await sql<{ id: string }>`SELECT id FROM companies
      WHERE code=${input.companyCode} AND active=true FOR UPDATE`.execute(trx)
    ).rows[0];
    if (!company) throw new Error('Active approved local company is required');
    const actor = await resolveOperationsBootstrapActor(trx, company.id, input.actorUsername);
    const marker = (
      await sql<{ response_json: unknown }>`SELECT response_json FROM idempotency_keys
      WHERE company_id=${company.id} AND scope='BOOTSTRAP_OPERATIONS'
        AND key_value='minimum-f2a-structure-v1' FOR UPDATE`.execute(trx)
    ).rows[0];
    const source = sourceSchema.safeParse(marker?.response_json);
    if (
      !source.success ||
      source.data.company_id !== company.id ||
      source.data.actor_user_id !== actor
    )
      throw new Error('Existing approved operations bootstrap is required');
    const original = source.data;
    const hierarchy = (
      await sql<{ valid: boolean }>`SELECT EXISTS(
      SELECT 1 FROM branches b JOIN warehouses w ON w.company_id=b.company_id AND w.branch_id=b.id
      JOIN stock_locations l ON l.company_id=w.company_id AND l.warehouse_id=w.id AND l.branch_id=b.id
      WHERE b.company_id=${company.id} AND b.id=${original.branch_id}
        AND w.id=${original.warehouse_id} AND l.id=${original.stock_location_id}
        AND b.active=true AND b.deleted_at IS NULL AND w.active=true AND w.deleted_at IS NULL
        AND l.active=true AND l.deleted_at IS NULL AND l.location_type='WAREHOUSE' AND l.sellable=true
    ) AS valid`.execute(trx)
    ).rows[0]?.valid;
    if (!hierarchy) throw new Error('Approved source hierarchy is inactive or incompatible');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          version: 1,
          input,
          source: original,
          fixture: INVENTORY_UAT_CONFIG,
        }),
      )
      .digest('hex');
    const prior = (
      await sql<{ request_hash: string; response_json: unknown }>`
      SELECT request_hash,response_json FROM idempotency_keys WHERE company_id=${company.id}
        AND scope=${scope} AND key_value=${key} FOR UPDATE`.execute(trx)
    ).rows[0];
    const stored = prior ? resultSchema.safeParse(prior.response_json) : undefined;
    if (prior && (prior.request_hash !== fingerprint || !stored?.success))
      throw new Error('Inventory UAT configuration replay conflicts with original input');

    type Warehouse = {
      id: string;
      code: string;
      branch_id: string;
      name: string;
      address_json: unknown;
      allow_sales_issue: boolean;
      active: boolean;
      deleted_at: Date | null;
    };
    type Location = {
      id: string;
      code: string;
      branch_id: string | null;
      warehouse_id: string | null;
      name: string;
      location_type: string;
      sellable: boolean;
      active: boolean;
      deleted_at: Date | null;
    };
    type Reason = {
      id: string;
      code: string;
      name: string;
      module: string;
      requires_note: boolean;
      requires_attachment: boolean;
      active: boolean;
      deleted_at: Date | null;
    };
    let warehouse = (
      await sql<Warehouse>`SELECT id,code,branch_id,name,address_json,allow_sales_issue,active,deleted_at
      FROM warehouses WHERE company_id=${company.id} AND upper(code)=${INVENTORY_UAT_CONFIG.warehouseCode}
      FOR UPDATE`.execute(trx)
    ).rows;
    let locations = (
      await sql<Location>`SELECT id,code,branch_id,warehouse_id,name,location_type,sellable,active,deleted_at
      FROM stock_locations WHERE company_id=${company.id} AND upper(code)=${INVENTORY_UAT_CONFIG.locationCode}
      FOR UPDATE`.execute(trx)
    ).rows;
    let reasons = (
      await sql<Reason>`SELECT id,code,name,module,requires_note,requires_attachment,active,deleted_at
      FROM reason_codes WHERE company_id=${company.id} AND upper(code)=${INVENTORY_UAT_CONFIG.reasonCode}
      FOR UPDATE`.execute(trx)
    ).rows;
    if (warehouse.length > 1 || locations.length > 1 || reasons.length > 1)
      throw new Error('Conflicting inventory UAT configuration exists');
    const w = warehouse[0],
      l = locations[0],
      r = reasons[0];
    const denied = (
      await sql<{ denied: boolean }>`SELECT EXISTS(SELECT 1 FROM user_scopes s
      WHERE s.company_id=${company.id} AND s.effect='DENY'
        AND ((s.scope_type='COMPANY' AND s.scope_id=${company.id})
          OR (s.scope_type='BRANCH' AND s.scope_id=${original.branch_id})
          OR (s.scope_type='WAREHOUSE' AND s.scope_id IN(${original.warehouse_id},${w?.id ?? original.warehouse_id})))
        AND (s.user_id=${actor} OR s.role_id IN(SELECT ur.role_id FROM user_roles ur
          JOIN roles role ON role.company_id=ur.company_id AND role.id=ur.role_id
          WHERE ur.company_id=${company.id} AND ur.user_id=${actor}
            AND ur.effective_from<=statement_timestamp()
            AND (ur.effective_to IS NULL OR ur.effective_to>statement_timestamp())
            AND role.active=true AND role.deleted_at IS NULL))) AS denied`.execute(trx)
    ).rows[0]?.denied;
    if (denied) throw new Error('Explicit DENY blocks inventory UAT configuration');
    if (
      (w &&
        (!w.active ||
          w.deleted_at ||
          w.code !== INVENTORY_UAT_CONFIG.warehouseCode ||
          w.id === original.warehouse_id ||
          w.branch_id !== original.branch_id ||
          w.name !== INVENTORY_UAT_CONFIG.warehouseName ||
          w.allow_sales_issue ||
          JSON.stringify(w.address_json) !== '{}')) ||
      (l &&
        (!w ||
          !l.active ||
          l.deleted_at ||
          l.code !== INVENTORY_UAT_CONFIG.locationCode ||
          l.branch_id !== original.branch_id ||
          l.warehouse_id !== w.id ||
          l.name !== INVENTORY_UAT_CONFIG.locationName ||
          l.location_type !== 'WAREHOUSE' ||
          !l.sellable)) ||
      (r &&
        (!r.active ||
          r.deleted_at ||
          r.code !== INVENTORY_UAT_CONFIG.reasonCode ||
          r.module !== 'INVENTORY' ||
          r.name !== INVENTORY_UAT_CONFIG.reasonName ||
          r.requires_note ||
          r.requires_attachment))
    )
      throw new Error('Conflicting inventory UAT configuration exists');
    if (prior) {
      if (
        !stored?.success ||
        !w ||
        !l ||
        !r ||
        w.id !== stored.data.destination_warehouse_id ||
        l.id !== stored.data.destination_stock_location_id ||
        r.id !== stored.data.reason_code_id
      )
        throw new Error('Inventory UAT configuration replay drift');
      return { ...stored.data, replayed: true };
    }
    const created: z.infer<typeof resultSchema>['created'] = [];
    if (!w) {
      warehouse = (
        await sql<Warehouse>`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,
        allow_sales_issue,active,created_by,updated_by) VALUES(${randomUUID()},${company.id},${original.branch_id},
        ${INVENTORY_UAT_CONFIG.warehouseCode},${INVENTORY_UAT_CONFIG.warehouseName},'{}'::jsonb,false,true,${actor},${actor})
        RETURNING id,code,branch_id,name,address_json,allow_sales_issue,active,deleted_at`.execute(
          trx,
        )
      ).rows;
      created.push('warehouse');
    }
    if (!l) {
      locations = (
        await sql<Location>`INSERT INTO stock_locations(id,company_id,branch_id,warehouse_id,
        location_type,code,name,sellable,active,created_by,updated_by) VALUES(${randomUUID()},${company.id},
        ${original.branch_id},${warehouse[0]!.id},'WAREHOUSE',${INVENTORY_UAT_CONFIG.locationCode},
        ${INVENTORY_UAT_CONFIG.locationName},true,true,${actor},${actor})
        RETURNING id,code,branch_id,warehouse_id,name,location_type,sellable,active,deleted_at`.execute(
          trx,
        )
      ).rows;
      created.push('stock_location');
    }
    if (!r) {
      reasons = (
        await sql<Reason>`INSERT INTO reason_codes(id,company_id,module,code,name,requires_note,
        requires_attachment,active,created_by,updated_by) VALUES(${randomUUID()},${company.id},'INVENTORY',
        ${INVENTORY_UAT_CONFIG.reasonCode},${INVENTORY_UAT_CONFIG.reasonName},false,false,true,${actor},${actor})
        RETURNING id,code,name,module,requires_note,requires_attachment,active,deleted_at`.execute(
          trx,
        )
      ).rows;
      created.push('reason_code');
    }
    const result = {
      ...original,
      destination_warehouse_id: warehouse[0]!.id,
      destination_stock_location_id: locations[0]!.id,
      reason_code_id: reasons[0]!.id,
      created,
    };
    const evidence = {
      seed_class: 'BUSINESS_UAT_SEED',
      environment: 'LOCAL_PRE_UAT',
      ...result,
      fixture: INVENTORY_UAT_CONFIG,
    };
    const requestId = `bootstrap:uat-inventory-config:${company.id}`;
    await appendAuditLog(trx, {
      companyId: company.id,
      actorUserId: actor,
      actorType: 'USER',
      action: INVENTORY_UAT_CONFIG_ACTION,
      entityType: 'uat_inventory_config',
      entityId: company.id,
      branchId: original.branch_id,
      requestId,
      after: evidence,
    });
    await appendOutboxEvent(trx, {
      companyId: company.id,
      aggregateType: 'uat_inventory_config',
      aggregateId: company.id,
      eventType: INVENTORY_UAT_CONFIG_ACTION,
      requestId,
      payload: evidence,
    });
    await sql`INSERT INTO idempotency_keys(id,company_id,scope,key_value,request_hash,response_code,
      response_json,expires_at,created_by) VALUES(${randomUUID()},${company.id},${scope},${key},${fingerprint},
      200,${JSON.stringify(result)}::jsonb,TIMESTAMPTZ 'infinity',${actor})`.execute(trx);
    return { ...result, replayed: false };
  });
}
