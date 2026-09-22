import { randomUUID } from 'node:crypto';
import { createDatabase, createPool, type Database } from '@tbpsr/database';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { InventoryPostingService } from '../../src/modules/inventory/inventory-posting.service.js';
import { StockOpnameService } from '../../src/modules/inventory/stock-opname.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('F2-A.4 PostgreSQL-native stock opname posting', () => {
  let pool: Pool;
  let db: Database;
  let service: StockOpnameService;
  let posting: InventoryPostingService;
  const companyId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const warehouseId = randomUUID();
  const locationId = randomUUID();
  const categoryId = randomUUID();
  const unitId = randomUUID();
  const productId = randomUUID();
  const skuId = randomUUID();
  const skuUnitId = randomUUID();
  const secondaryProductId = randomUUID();
  const secondarySkuId = randomUUID();
  const secondarySkuUnitId = randomUUID();
  const roleId = randomUUID();
  const policyId = randomUUID();
  const reasonId = randomUUID();
  const actor: ActorContext = {
    companyId,
    userId,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  beforeAll(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl)
      throw new Error('DATABASE_URL is required for PostgreSQL-native verification');
    pool = createPool(databaseUrl);
    db = createDatabase(pool);
    const access = new AccessPolicyService(db);
    const audit = new AuditService();
    const idempotency = new IdempotencyService();
    const outbox = new OutboxService();
    const registry = new ApprovalSubjectAdapterRegistry();
    const approvals = new ApprovalRequestService(db, registry, access, idempotency, audit, outbox);
    posting = new InventoryPostingService(db, audit, idempotency, outbox);
    service = new StockOpnameService(db, access, approvals, posting, audit, idempotency, outbox);

    await pool.query(`INSERT INTO companies(id,code,name) VALUES ($1,$2,'F2-A.4 Native')`, [
      companyId,
      `O${companyId.slice(0, 7)}`,
    ]);
    await pool.query(
      `INSERT INTO users(id,company_id,username,account_status,active,created_by)
       VALUES ($1,$2,$3,'ACTIVE',true,$1)`,
      [userId, companyId, `u-${userId.slice(0, 8)}`],
    );
    await pool.query(
      `INSERT INTO branches(id,company_id,code,name,address_json,created_by)
       VALUES ($1,$2,$3,'Native branch','{}',$4)`,
      [branchId, companyId, `B${branchId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by)
       VALUES ($1,$2,$3,$4,'Native warehouse','{}',$5)`,
      [warehouseId, companyId, branchId, `W${warehouseId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO stock_locations(
         id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
       ) VALUES ($1,$2,$3,$4,'WAREHOUSE',$5,'Main',true,$6)`,
      [locationId, companyId, branchId, warehouseId, `L${locationId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO categories(id,company_id,code,name,created_by)
       VALUES ($1,$2,$3,'Native category',$4)`,
      [categoryId, companyId, `C${categoryId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
       VALUES ($1,$2,$3,'Piece','COUNT',4,$4)`,
      [unitId, companyId, `U${unitId.slice(0, 7)}`, userId],
    );
    const productClient = await pool.connect();
    try {
      await productClient.query('BEGIN');
      await productClient.query(
        `INSERT INTO products(id,company_id,code,name,category_id,created_by)
         VALUES ($1,$2,$3,'Native product',$4,$5)`,
        [productId, companyId, `P${productId.slice(0, 7)}`, categoryId, userId],
      );
      await productClient.query(
        `INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [skuId, companyId, productId, `SKU-${skuId.slice(0, 7)}`, unitId, userId],
      );
      await productClient.query(
        `INSERT INTO sku_units(
           id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
         ) VALUES ($1,$2,$3,$4,1,'2026-01-01Z',$5)`,
        [skuUnitId, companyId, skuId, unitId, userId],
      );
      await productClient.query(
        `INSERT INTO products(id,company_id,code,name,category_id,created_by)
         VALUES ($1,$2,$3,'Secondary native product',$4,$5)`,
        [secondaryProductId, companyId, `P${secondaryProductId.slice(0, 7)}`, categoryId, userId],
      );
      await productClient.query(
        `INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          secondarySkuId,
          companyId,
          secondaryProductId,
          `SKU-${secondarySkuId.slice(0, 7)}`,
          unitId,
          userId,
        ],
      );
      await productClient.query(
        `INSERT INTO sku_units(
           id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
         ) VALUES ($1,$2,$3,$4,1,'2026-01-01Z',$5)`,
        [secondarySkuUnitId, companyId, secondarySkuId, unitId, userId],
      );
      await productClient.query('COMMIT');
    } catch (error) {
      await productClient.query('ROLLBACK');
      throw error;
    } finally {
      productClient.release();
    }
    await pool.query(
      `INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
       VALUES ($1,$2,'INVENTORY',$3,'Opname',$4)`,
      [reasonId, companyId, `R${reasonId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO roles(id,company_id,code,name,created_by)
       VALUES ($1,$2,$3,'Opname operator',$4)`,
      [roleId, companyId, `R${roleId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
       VALUES ($1,$2,$3,'2026-01-01Z',$2)`,
      [companyId, userId, roleId],
    );
    await pool.query(
      `INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
       SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code='inventory.opname.post'`,
      [companyId, roleId, userId],
    );
    await pool.query(
      `INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by)
       VALUES ($1,$2,'WAREHOUSE',$3,'ALLOW',$2)`,
      [companyId, userId, warehouseId],
    );
    await pool.query(
      `INSERT INTO approval_policies(
         id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
       ) VALUES ($1,$2,'inventory','inventory.opname.post','WAREHOUSE',$3,'{}','2026-01-01Z',$4)`,
      [policyId, companyId, warehouseId, userId],
    );
  }, 60_000);

  afterAll(async () => db.destroy());

  async function setCanonicalQuantity(
    targetSkuId: string,
    targetQuantity: string,
  ): Promise<{ qty_balance: string; version_no: number; last_ledger_id: string }> {
    const current = await pool.query<{ qty_balance: string }>(
      `SELECT qty_balance::text FROM stock_balances
       WHERE company_id=$1 AND sku_id=$2 AND stock_location_id=$3`,
      [companyId, targetSkuId, locationId],
    );
    const currentQuantity = BigInt(current.rows[0]?.qty_balance.split('.')[0] ?? '0');
    const desiredQuantity = BigInt(targetQuantity);
    const delta = desiredQuantity - currentQuantity;
    if (!current.rows[0]) {
      await posting.post(actor, randomUUID(), {
        posting_type: 'OPENING_BALANCE',
        movement_type: 'OPENING_BALANCE',
        stock_location_id: locationId,
        sku_id: targetSkuId,
        quantity: targetQuantity,
        occurred_at: '2026-09-21T00:00:00Z',
        reference_type: 'MIGRATION',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
        source_system: 'F2A4_NATIVE_TEST',
        external_id: randomUUID(),
      });
    } else if (delta !== 0n) {
      await posting.post(actor, randomUUID(), {
        posting_type: 'STOCK_ADJUSTMENT',
        movement_type: delta > 0n ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
        stock_location_id: locationId,
        sku_id: targetSkuId,
        quantity: (delta > 0n ? delta : -delta).toString(),
        occurred_at: '2026-09-21T00:00:00Z',
        reference_type: 'STOCK_ADJUSTMENT',
        reference_id: randomUUID(),
        reference_line_id: randomUUID(),
        reason_code_id: reasonId,
      });
    }
    const snapshot = await pool.query<{
      qty_balance: string;
      version_no: number;
      last_ledger_id: string;
    }>(
      `SELECT qty_balance::text,version_no,last_ledger_id FROM stock_balances
       WHERE company_id=$1 AND sku_id=$2 AND stock_location_id=$3`,
      [companyId, targetSkuId, locationId],
    );
    return snapshot.rows[0]!;
  }

  async function postFixtureMovement(targetSkuId: string, quantity: string): Promise<void> {
    await posting.post(actor, randomUUID(), {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: locationId,
      sku_id: targetSkuId,
      quantity,
      occurred_at: '2026-09-21T00:01:00Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
    });
  }

  async function approvedOpname(
    lines: Array<{
      skuId: string;
      skuUnitId: string;
      systemQuantity: string;
      countedQuantity: string;
    }> = [{ skuId, skuUnitId, systemQuantity: '10', countedQuantity: '11' }],
  ): Promise<string> {
    const opnameId = randomUUID();
    const approvalId = randomUUID();
    const snapshots = new Map<
      string,
      { qty_balance: string; version_no: number; last_ledger_id: string }
    >();
    for (const line of lines) {
      snapshots.set(line.skuId, await setCanonicalQuantity(line.skuId, line.systemQuantity));
    }
    await pool.query(
      `INSERT INTO stock_opnames(
         id,company_id,branch_id,warehouse_id,document_no,reason_code_id,status,
         snapshot_at,started_at,correlation_id,version_no,created_by,updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,'DRAFT',now(),now(),$7,1,$8,$8)`,
      [
        opnameId,
        companyId,
        branchId,
        warehouseId,
        `OPN-${opnameId}`,
        reasonId,
        randomUUID(),
        userId,
      ],
    );
    for (const [index, line] of lines.entries()) {
      const snapshot = snapshots.get(line.skuId)!;
      await pool.query(
        `INSERT INTO stock_opname_items(
           id,company_id,stock_opname_id,line_no,sku_id,stock_location_id,sku_unit_id,
           system_qty_base,system_balance_version,snapshot_last_ledger_id,counted_qty_base,
           reason_code_id,created_by,updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)`,
        [
          randomUUID(),
          companyId,
          opnameId,
          index + 1,
          line.skuId,
          locationId,
          line.skuUnitId,
          snapshot.qty_balance,
          snapshot.version_no,
          snapshot.last_ledger_id,
          line.countedQuantity,
          reasonId,
          userId,
        ],
      );
    }
    await pool.query(
      `UPDATE stock_opnames
       SET status='COUNTING', version_no=2, updated_at=now(), updated_by=$3
       WHERE company_id=$1 AND id=$2`,
      [companyId, opnameId, userId],
    );
    await pool.query(
      `INSERT INTO approval_requests(
         id,company_id,document_no,status,created_by,approval_policy_id,
         approval_policy_version_no,policy_snapshot_json,subject_type,subject_id,
         subject_version_no,action_code,scope_type,scope_id,proposed_payload_json,
         payload_schema_version,payload_hash,requested_by,requested_at,current_step_no,
         current_approver_role_id,step_started_at,decision_at,correlation_id
       ) VALUES ($1,$2,$3,'APPROVED',$4,$5,1,'{}','inventory.stock_opname',$6,2,
         'inventory.opname.post','WAREHOUSE',$7,'{}',1,$8,$4,now(),1,NULL,now(),now(),$9)`,
      [
        approvalId,
        companyId,
        `APR-${approvalId}`,
        userId,
        policyId,
        opnameId,
        warehouseId,
        '0'.repeat(64),
        randomUUID(),
      ],
    );
    await pool.query(
      `UPDATE stock_opnames
       SET status='PENDING_APPROVAL', submitted_at=now(), submitted_by=$3,
           approval_request_id=$4, version_no=3, updated_at=now(), updated_by=$3
       WHERE company_id=$1 AND id=$2`,
      [companyId, opnameId, userId, approvalId],
    );
    await pool.query(
      `UPDATE stock_opnames
       SET status='APPROVED', approved_at=now(), approved_by=$3,
           version_no=4, updated_at=now(), updated_by=$3
       WHERE company_id=$1 AND id=$2`,
      [companyId, opnameId, userId],
    );
    return opnameId;
  }

  it('serializes concurrent post commands so one variance is applied exactly once', async () => {
    const id = await approvedOpname();
    const settled = await Promise.allSettled([
      service.post(actor, randomUUID(), id, 4),
      service.post(actor, randomUUID(), id, 4),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
    const evidence = await pool.query<{
      status: string;
      balance: string;
      ledger: number;
      actions: number;
    }>(
      `SELECT
       (SELECT status FROM stock_opnames WHERE company_id=$1 AND id=$2) AS status,
       (SELECT qty_balance::text FROM stock_balances
         WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS balance,
       (SELECT count(*)::int FROM inventory_ledger
         WHERE company_id=$1 AND reference_type='STOCK_OPNAME' AND reference_id=$2) AS ledger,
       (SELECT count(*)::int FROM audit_logs
         WHERE company_id=$1 AND entity_type='stock_opname' AND entity_id=$2
           AND action='inventory.opname.posted') AS actions`,
      [companyId, id, skuId, locationId],
    );
    expect(evidence.rows[0]).toEqual({
      status: 'POSTED',
      balance: '11.0000',
      ledger: 1,
      actions: 1,
    });
  });

  it('fails closed when the canonical balance changed after the snapshot', async () => {
    const id = await approvedOpname();
    await postFixtureMovement(skuId, '2');
    await expect(service.post(actor, randomUUID(), id, 4)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    const evidence = await pool.query<{ status: string; ledger: number }>(
      `SELECT
       (SELECT status FROM stock_opnames WHERE company_id=$1 AND id=$2) AS status,
       (SELECT count(*)::int FROM inventory_ledger
         WHERE company_id=$1 AND reference_type='STOCK_OPNAME' AND reference_id=$2) AS ledger`,
      [companyId, id],
    );
    expect(evidence.rows[0]).toEqual({ status: 'APPROVED', ledger: 0 });
  });

  it('rolls back an all-or-nothing multi-line post when one snapshot has drifted', async () => {
    const id = await approvedOpname([
      { skuId, skuUnitId, systemQuantity: '10', countedQuantity: '11' },
      {
        skuId: secondarySkuId,
        skuUnitId: secondarySkuUnitId,
        systemQuantity: '5',
        countedQuantity: '6',
      },
    ]);
    await postFixtureMovement(secondarySkuId, '2');
    await expect(service.post(actor, randomUUID(), id, 4)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    const evidence = await pool.query<{
      status: string;
      ledger: number;
      primary_balance: string;
    }>(
      `SELECT
       (SELECT status FROM stock_opnames WHERE company_id=$1 AND id=$2) AS status,
       (SELECT count(*)::int FROM inventory_ledger
         WHERE company_id=$1 AND reference_type='STOCK_OPNAME' AND reference_id=$2) AS ledger,
       (SELECT qty_balance::text FROM stock_balances
         WHERE company_id=$1 AND sku_id=$3 AND stock_location_id=$4) AS primary_balance`,
      [companyId, id, skuId, locationId],
    );
    expect(evidence.rows[0]).toEqual({
      status: 'APPROVED',
      ledger: 0,
      primary_balance: '10.0000',
    });
  });
});
