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
import { StockAdjustmentService } from '../../src/modules/inventory/stock-adjustment.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const runNative = process.env.RUN_POSTGRES_INTEGRATION === 'true';

describe.skipIf(!runNative)('F2-A.3 PostgreSQL-native stock adjustment posting', () => {
  let pool: Pool;
  let db: Database;
  let service: StockAdjustmentService;
  const companyId = randomUUID();
  const userId = randomUUID();
  const branchId = randomUUID();
  const warehouseId = randomUUID();
  const locationId = randomUUID();
  const categoryId = randomUUID();
  const unitId = randomUUID();
  const roleId = randomUUID();
  const approverRoleId = randomUUID();
  const policyId = randomUUID();
  const productIds = [randomUUID(), randomUUID()];
  const skuIds = [randomUUID(), randomUUID()];
  const skuUnitIds = [randomUUID(), randomUUID()];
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
    const posting = new InventoryPostingService(db, audit, idempotency, outbox);
    service = new StockAdjustmentService(
      db,
      access,
      approvals,
      posting,
      audit,
      idempotency,
      outbox,
    );
    await pool.query(`INSERT INTO companies(id,code,name) VALUES ($1,$2,'F2-A.3 Native')`, [
      companyId,
      `A${companyId.slice(0, 7)}`,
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
      `INSERT INTO categories(id,company_id,code,name,created_by)
       VALUES ($1,$2,$3,'Native category',$4)`,
      [categoryId, companyId, `C${categoryId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
       VALUES ($1,$2,$3,'Piece','COUNT',4,$4)`,
      [unitId, companyId, `U${unitId.slice(0, 7)}`, userId],
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const index of [0, 1]) {
        await client.query(
          `INSERT INTO products(id,company_id,code,name,category_id,created_by)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            productIds[index],
            companyId,
            `P${index}-${companyId.slice(0, 4)}`,
            `Product ${index}`,
            categoryId,
            userId,
          ],
        );
        await client.query(
          `INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [
            skuIds[index],
            companyId,
            productIds[index],
            `SKU-${index}-${companyId.slice(0, 4)}`,
            unitId,
            userId,
          ],
        );
        await client.query(
          `INSERT INTO sku_units(id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by)
           VALUES ($1,$2,$3,$4,1,'2026-01-01Z',$5)`,
          [skuUnitIds[index], companyId, skuIds[index], unitId, userId],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await pool.query(
      `INSERT INTO stock_locations(
         id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
       ) VALUES ($1,$2,$3,$4,'WAREHOUSE',$5,'Main',true,$6)`,
      [locationId, companyId, branchId, warehouseId, `L${locationId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
       VALUES ($1,$2,'INVENTORY',$3,'Correction',$4)`,
      [reasonId, companyId, `R${reasonId.slice(0, 7)}`, userId],
    );
    await pool.query(
      `INSERT INTO roles(id,company_id,code,name,created_by) VALUES
       ($1,$2,$3,'Adjuster',$5),($4,$2,$6,'Approver',$5)`,
      [
        roleId,
        companyId,
        `R${roleId.slice(0, 7)}`,
        approverRoleId,
        userId,
        `A${approverRoleId.slice(0, 7)}`,
      ],
    );
    await pool.query(
      `INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by)
       VALUES ($1,$2,$3,'2026-01-01Z',$2)`,
      [companyId, userId, roleId],
    );
    await pool.query(
      `INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by)
       SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code LIKE 'inventory.adjustment.%'`,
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
       ) VALUES ($1,$2,'inventory','inventory.adjustment.post','WAREHOUSE',$3,'{}','2026-01-01Z',$4)`,
      [policyId, companyId, warehouseId, userId],
    );
  }, 60_000);

  afterAll(async () => {
    await db.destroy();
  });

  async function approvedAdjustment(
    deltas: Array<{ sku: number; quantity: string }>,
  ): Promise<string> {
    const adjustmentId = randomUUID();
    const approvalId = randomUUID();
    await pool.query(
      `INSERT INTO approval_requests(
         id,company_id,document_no,status,created_by,approval_policy_id,
         approval_policy_version_no,policy_snapshot_json,subject_type,subject_id,
         subject_version_no,action_code,scope_type,scope_id,proposed_payload_json,
         payload_schema_version,payload_hash,requested_by,requested_at,current_step_no,
         current_approver_role_id,step_started_at,decision_at,correlation_id
       ) VALUES ($1,$2,$3,'APPROVED',$4,$5,1,'{}','inventory.stock_adjustment',$6,1,
         'inventory.adjustment.post','WAREHOUSE',$7,'{}',1,$8,$4,now(),1,NULL,now(),now(),$9)`,
      [
        approvalId,
        companyId,
        `APR-${approvalId}`,
        userId,
        policyId,
        adjustmentId,
        warehouseId,
        '0'.repeat(64),
        randomUUID(),
      ],
    );
    await pool.query(
      `INSERT INTO stock_adjustments(
         id,company_id,branch_id,warehouse_id,document_no,adjustment_type,reason_code_id,
         notes,correlation_id,created_by,updated_by
       ) VALUES ($1,$2,$3,$4,$5,'MANUAL',$6,'Native',$7,$8,$8)`,
      [
        adjustmentId,
        companyId,
        branchId,
        warehouseId,
        `ADJ-${adjustmentId}`,
        reasonId,
        actor.requestId,
        userId,
      ],
    );
    for (const [index, line] of deltas.entries()) {
      await pool.query(
        `INSERT INTO stock_adjustment_items(
           id,company_id,stock_adjustment_id,line_no,sku_id,stock_location_id,sku_unit_id,
           quantity_delta,qty_delta_base,created_by,updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$9)`,
        [
          randomUUID(),
          companyId,
          adjustmentId,
          index + 1,
          skuIds[line.sku],
          locationId,
          skuUnitIds[line.sku],
          line.quantity,
          userId,
        ],
      );
    }
    await pool.query(
      `UPDATE stock_adjustments SET status='PENDING_APPROVAL',approval_request_id=$1,
       submitted_at=now(),submitted_by=$2,version_no=2,updated_at=now(),updated_by=$2 WHERE id=$3`,
      [approvalId, userId, adjustmentId],
    );
    await pool.query(
      `UPDATE stock_adjustments SET status='APPROVED',version_no=3,updated_at=now(),updated_by=$1 WHERE id=$2`,
      [userId, adjustmentId],
    );
    return adjustmentId;
  }

  it('installs the reconciled canonical adjustment status constraint', async () => {
    const constraint = await pool.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conname = 'stock_adjustments_status_ck'`,
    );
    expect(constraint.rows[0]?.definition).toContain('PENDING_APPROVAL');
    expect(constraint.rows[0]?.definition).not.toContain('REJECTED');
  });

  it('serializes concurrent post commands so exactly one commits without duplicate stock', async () => {
    const id = await approvedAdjustment([{ sku: 0, quantity: '4.2500' }]);
    const settled = await Promise.allSettled([
      service.post(actor, randomUUID(), id, 3),
      service.post(actor, randomUUID(), id, 3),
    ]);
    expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = settled.find((result) => result.status === 'rejected');
    expect(loser).toMatchObject({ reason: { code: 'VERSION_CONFLICT' } });
    const evidence = await pool.query<{
      ledger: number;
      postings: number;
      balance: string;
      status: string;
    }>(
      `SELECT
       (SELECT count(*)::int FROM inventory_ledger WHERE company_id=$1 AND reference_id=$2) AS ledger,
       (SELECT count(DISTINCT inventory_posting_id)::int FROM inventory_ledger
         WHERE company_id=$1 AND reference_id=$2) AS postings,
       (SELECT qty_balance::text FROM stock_balances WHERE company_id=$1 AND sku_id=$3
         AND stock_location_id=$4) AS balance,
       (SELECT status FROM stock_adjustments WHERE company_id=$1 AND id=$2) AS status`,
      [companyId, id, skuIds[0], locationId],
    );
    expect(evidence.rows[0]).toEqual({
      ledger: 1,
      postings: 1,
      balance: '4.2500',
      status: 'POSTED',
    });
  });

  it('rolls back every line when a later line violates negative-stock policy', async () => {
    const id = await approvedAdjustment([
      { sku: 0, quantity: '1.0000' },
      { sku: 1, quantity: '-1.0000' },
    ]);
    await expect(service.post(actor, randomUUID(), id, 3)).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    const evidence = await pool.query<{ ledger: number; postings: number; status: string }>(
      `SELECT
       (SELECT count(*)::int FROM inventory_ledger WHERE company_id=$1 AND reference_id=$2) AS ledger,
       (SELECT count(DISTINCT inventory_posting_id)::int FROM inventory_ledger
         WHERE company_id=$1 AND reference_id=$2) AS postings,
       (SELECT status FROM stock_adjustments WHERE company_id=$1 AND id=$2) AS status`,
      [companyId, id],
    );
    expect(evidence.rows[0]).toEqual({ ledger: 0, postings: 0, status: 'APPROVED' });
  });
});
