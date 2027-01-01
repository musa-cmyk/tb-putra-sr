import { createHash, randomUUID } from 'node:crypto';
import type { OperationsBootstrapConfig } from '@tbpsr/config';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { appendAuditLog, appendOutboxEvent } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';

type BootstrapConfig = Pick<OperationsBootstrapConfig, 'appEnv'>;

export interface OperationsBootstrapInput {
  companyCode: string;
  branchCode: string;
  branchName: string;
  branchAddress: Record<string, JsonValue>;
  warehouseCode: string;
  warehouseName: string;
  warehouseAddress: Record<string, JsonValue>;
  stockLocationCode: string;
  stockLocationName: string;
  actorUsername: string;
}

export interface OperationsBootstrapResult {
  company_id: string;
  actor_user_id: string;
  branch_id: string;
  warehouse_id: string;
  stock_location_id: string;
  replayed: boolean;
}

interface IdempotencyRow {
  id: string;
  request_hash: string;
  response_json: JsonValue | null;
}

const IDEMPOTENCY_SCOPE = 'BOOTSTRAP_OPERATIONS';
const IDEMPOTENCY_KEY = 'minimum-f2a-structure-v1';
const EVIDENCE_ACTION = 'bootstrap.operations.created';

function stable(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
    .join(',')}}`;
}

function requestHash(input: OperationsBootstrapInput): string {
  return createHash('sha256')
    .update(stable({ schema_version: 1, ...input }))
    .digest('hex');
}

function storedResult(value: JsonValue | null): Omit<OperationsBootstrapResult, 'replayed'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Operations bootstrap idempotency evidence is incomplete');
  }
  const record = value as Record<string, JsonValue>;
  const keys = [
    'company_id',
    'actor_user_id',
    'branch_id',
    'warehouse_id',
    'stock_location_id',
  ] as const;
  for (const key of keys) {
    if (typeof record[key] !== 'string') {
      throw new Error('Operations bootstrap idempotency evidence is incomplete');
    }
  }
  return {
    company_id: record.company_id as string,
    actor_user_id: record.actor_user_id as string,
    branch_id: record.branch_id as string,
    warehouse_id: record.warehouse_id as string,
    stock_location_id: record.stock_location_id as string,
  };
}

/** The branch address is left out: the owner edits it in the app (PUB-MAP-01). */
async function assertExactReplay(
  trx: Transaction<DatabaseSchema>,
  input: OperationsBootstrapInput,
  result: Omit<OperationsBootstrapResult, 'replayed'>,
): Promise<void> {
  const exact = await sql<{ exact: boolean }>`
    SELECT EXISTS(
      SELECT 1
      FROM companies company
      JOIN branches branch
        ON branch.company_id=company.id AND branch.id=${result.branch_id}
      JOIN warehouses warehouse
        ON warehouse.company_id=company.id AND warehouse.branch_id=branch.id
       AND warehouse.id=${result.warehouse_id}
      JOIN stock_locations location
        ON location.company_id=company.id AND location.branch_id=branch.id
       AND location.warehouse_id=warehouse.id AND location.id=${result.stock_location_id}
      WHERE company.id=${result.company_id} AND company.code=${input.companyCode}
        AND company.active=true
        AND branch.code=${input.branchCode} AND branch.name=${input.branchName}
        AND branch.active=true AND branch.deleted_at IS NULL
        AND branch.created_by=${result.actor_user_id} AND branch.updated_by=${result.actor_user_id}
        AND warehouse.code=${input.warehouseCode} AND warehouse.name=${input.warehouseName}
        AND warehouse.address_json=${JSON.stringify(input.warehouseAddress)}::jsonb
        AND warehouse.active=true AND warehouse.deleted_at IS NULL
        AND warehouse.created_by=${result.actor_user_id} AND warehouse.updated_by=${result.actor_user_id}
        AND location.code=${input.stockLocationCode} AND location.name=${input.stockLocationName}
        AND location.location_type='WAREHOUSE' AND location.sellable=true
        AND location.active=true AND location.deleted_at IS NULL
        AND location.created_by=${result.actor_user_id} AND location.updated_by=${result.actor_user_id}
    ) AS exact
  `.execute(trx);
  if (!exact.rows[0]?.exact) {
    throw new Error(
      'Existing operations bootstrap hierarchy does not exactly match the approved input',
    );
  }
}

export async function resolveOperationsBootstrapActor(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
  username: string,
): Promise<string> {
  const actor = await sql<{ id: string }>`
    SELECT actor.id
    FROM users actor
    JOIN user_roles assignment
      ON assignment.company_id=actor.company_id AND assignment.user_id=actor.id
    JOIN roles role
      ON role.company_id=assignment.company_id AND role.id=assignment.role_id
    WHERE actor.company_id=${companyId} AND lower(actor.username)=lower(${username})
      AND actor.active=true AND actor.account_status='ACTIVE' AND actor.deleted_at IS NULL
      AND role.code='SYSTEM_ADMIN' AND role.system_role=true
      AND role.active=true AND role.deleted_at IS NULL
      AND assignment.effective_from<=statement_timestamp()
      AND (assignment.effective_to IS NULL OR assignment.effective_to>statement_timestamp())
      AND EXISTS (
        SELECT 1 FROM user_scopes allowed
        WHERE allowed.company_id=actor.company_id AND allowed.scope_type='COMPANY'
          AND allowed.scope_id=actor.company_id AND allowed.effect='ALLOW'
          AND (allowed.user_id=actor.id OR allowed.role_id=role.id)
      )
      AND NOT EXISTS (
        SELECT 1 FROM user_scopes denied
        WHERE denied.company_id=actor.company_id AND denied.scope_type='COMPANY'
          AND denied.scope_id=actor.company_id AND denied.effect='DENY'
          AND (denied.user_id=actor.id OR denied.role_id=role.id)
      )
    ORDER BY actor.id
    LIMIT 1
    FOR UPDATE OF actor
  `.execute(trx);
  const row = actor.rows[0];
  if (!row) {
    throw new Error('A usable SYSTEM_ADMIN for the target company was not found');
  }
  return row.id;
}

export async function bootstrapOperations(
  db: Database,
  config: BootstrapConfig,
  input: OperationsBootstrapInput,
): Promise<OperationsBootstrapResult> {
  if (config.appEnv === 'production') {
    throw new Error(
      'Production operations bootstrap is not approved; use an approved production configuration/import ceremony',
    );
  }

  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`bootstrap:operations:${input.companyCode}`},0))`.execute(
      trx,
    );

    const company = await sql<{ id: string }>`
      SELECT id FROM companies
      WHERE code=${input.companyCode} AND active=true
      FOR UPDATE
    `.execute(trx);
    const companyId = company.rows[0]?.id;
    if (!companyId) throw new Error('Target company was not found or is inactive');

    const actorId = await resolveOperationsBootstrapActor(trx, companyId, input.actorUsername);
    const hash = requestHash(input);
    const existing = await sql<IdempotencyRow>`
      SELECT id,request_hash,response_json
      FROM idempotency_keys
      WHERE company_id=${companyId} AND scope=${IDEMPOTENCY_SCOPE} AND key_value=${IDEMPOTENCY_KEY}
      FOR UPDATE
    `.execute(trx);
    const prior = existing.rows[0];
    if (prior) {
      if (prior.request_hash !== hash) {
        throw new Error('Operations bootstrap replay conflicts with the original approved input');
      }
      const result = storedResult(prior.response_json);
      if (result.actor_user_id !== actorId) {
        throw new Error('Operations bootstrap replay conflicts with the original SYSTEM_ADMIN');
      }
      await assertExactReplay(trx, input, result);
      return { ...result, replayed: true };
    }

    const idempotencyId = randomUUID();
    await sql`
      INSERT INTO idempotency_keys(
        id,company_id,scope,key_value,request_hash,expires_at,created_by
      ) VALUES (
        ${idempotencyId},${companyId},${IDEMPOTENCY_SCOPE},${IDEMPOTENCY_KEY},${hash},
        TIMESTAMPTZ 'infinity',${actorId}
      )
    `.execute(trx);

    const branchId = randomUUID();
    const warehouseId = randomUUID();
    const stockLocationId = randomUUID();
    await sql`
      INSERT INTO branches(
        id,company_id,code,name,address_json,created_by,updated_by
      ) VALUES (
        ${branchId},${companyId},${input.branchCode},${input.branchName},
        ${JSON.stringify(input.branchAddress)}::jsonb,${actorId},${actorId}
      )
    `.execute(trx);
    await sql`
      INSERT INTO warehouses(
        id,company_id,branch_id,code,name,address_json,created_by,updated_by
      ) VALUES (
        ${warehouseId},${companyId},${branchId},${input.warehouseCode},${input.warehouseName},
        ${JSON.stringify(input.warehouseAddress)}::jsonb,${actorId},${actorId}
      )
    `.execute(trx);
    await sql`
      INSERT INTO stock_locations(
        id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,active,
        created_by,updated_by
      ) VALUES (
        ${stockLocationId},${companyId},${branchId},${warehouseId},'WAREHOUSE',
        ${input.stockLocationCode},${input.stockLocationName},true,true,${actorId},${actorId}
      )
    `.execute(trx);

    const result = {
      company_id: companyId,
      actor_user_id: actorId,
      branch_id: branchId,
      warehouse_id: warehouseId,
      stock_location_id: stockLocationId,
    } satisfies Omit<OperationsBootstrapResult, 'replayed'>;
    const evidence = {
      seed_class: 'BUSINESS_SEED',
      company_code: input.companyCode,
      branch_id: branchId,
      branch_code: input.branchCode,
      warehouse_id: warehouseId,
      warehouse_code: input.warehouseCode,
      stock_location_id: stockLocationId,
      stock_location_code: input.stockLocationCode,
      actor_user_id: actorId,
    } satisfies Record<string, JsonValue>;
    const requestId = `bootstrap:operations:${companyId}`;
    await appendAuditLog(trx, {
      companyId,
      actorUserId: actorId,
      actorType: 'USER',
      action: EVIDENCE_ACTION,
      entityType: 'operations_bootstrap',
      entityId: branchId,
      branchId,
      requestId,
      after: evidence,
    });
    await appendOutboxEvent(trx, {
      companyId,
      aggregateType: 'operations_bootstrap',
      aggregateId: branchId,
      eventType: EVIDENCE_ACTION,
      requestId,
      payload: evidence,
    });
    await sql`
      UPDATE idempotency_keys SET
        resource_type='operations_bootstrap',resource_id=${branchId},response_code=200,
        response_json=${JSON.stringify(result)}::jsonb,version_no=version_no+1,
        updated_at=now(),updated_by=${actorId}
      WHERE id=${idempotencyId}
    `.execute(trx);
    return { ...result, replayed: false };
  });
}
