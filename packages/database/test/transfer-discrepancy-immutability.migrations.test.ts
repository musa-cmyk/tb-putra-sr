import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrationsDirectory = resolve(fileURLToPath(new URL('../migrations', import.meta.url)));
const ids = {
  company: '72000000-0000-4000-8000-000000000001',
  user: '72000000-0000-4000-8000-000000000002',
  sourceBranch: '72000000-0000-4000-8000-000000000003',
  destinationBranch: '72000000-0000-4000-8000-000000000004',
  sourceWarehouse: '72000000-0000-4000-8000-000000000005',
  destinationWarehouse: '72000000-0000-4000-8000-000000000006',
  sourceLocation: '72000000-0000-4000-8000-000000000007',
  destinationLocation: '72000000-0000-4000-8000-000000000008',
  category: '72000000-0000-4000-8000-000000000009',
  unit: '72000000-0000-4000-8000-000000000010',
  product: '72000000-0000-4000-8000-000000000011',
  sku: '72000000-0000-4000-8000-000000000012',
  skuUnit: '72000000-0000-4000-8000-000000000013',
  reason: '72000000-0000-4000-8000-000000000014',
  role: '72000000-0000-4000-8000-000000000015',
  policy: '72000000-0000-4000-8000-000000000016',
  transfer: '72000000-0000-4000-8000-000000000017',
  transferItem: '72000000-0000-4000-8000-000000000018',
  discrepancy: '72000000-0000-4000-8000-000000000019',
  approval: '72000000-0000-4000-8000-000000000020',
  resolution: '72000000-0000-4000-8000-000000000021',
} as const;

describe('F2-A transfer discrepancy evidence immutability', () => {
  const db = new PGlite({ extensions: { btree_gist } });

  beforeAll(async () => {
    const migrations = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const migration of migrations) {
      await db.exec(await readFile(resolve(migrationsDirectory, migration), 'utf8'));
    }
    await db.exec(`
      INSERT INTO companies(id,code,name)
      VALUES ('${ids.company}','DISC','Discrepancy Guard');
      INSERT INTO users(id,company_id,username,account_status,active,created_by)
      VALUES ('${ids.user}','${ids.company}','discrepancy-user','ACTIVE',true,'${ids.user}');
      INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
        ('${ids.sourceBranch}','${ids.company}','SRC','Source','{}','${ids.user}'),
        ('${ids.destinationBranch}','${ids.company}','DST','Destination','{}','${ids.user}');
      INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
        ('${ids.sourceWarehouse}','${ids.company}','${ids.sourceBranch}','SRC','Source','{}','${ids.user}'),
        ('${ids.destinationWarehouse}','${ids.company}','${ids.destinationBranch}','DST','Destination','{}','${ids.user}');
      INSERT INTO stock_locations(
        id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,created_by
      ) VALUES
        ('${ids.sourceLocation}','${ids.company}','${ids.sourceBranch}','${ids.sourceWarehouse}',
          'WAREHOUSE','SRC','Source',true,'${ids.user}'),
        ('${ids.destinationLocation}','${ids.company}','${ids.destinationBranch}',
          '${ids.destinationWarehouse}','WAREHOUSE','DST','Destination',true,'${ids.user}');
      INSERT INTO categories(id,company_id,code,name,created_by)
      VALUES ('${ids.category}','${ids.company}','CAT','Category','${ids.user}');
      INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by)
      VALUES ('${ids.unit}','${ids.company}','PCS','Piece','COUNT',4,'${ids.user}');
      INSERT INTO products(id,company_id,code,name,category_id,created_by)
      VALUES ('${ids.product}','${ids.company}','PRODUCT','Product','${ids.category}','${ids.user}');
      BEGIN;
      INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by)
      VALUES ('${ids.sku}','${ids.company}','${ids.product}','SKU-1','${ids.unit}','${ids.user}');
      INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES (
        '${ids.skuUnit}','${ids.company}','${ids.sku}','${ids.unit}',1,
        '2026-01-01Z','${ids.user}'
      );
      COMMIT;
      INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES ('${ids.reason}','${ids.company}','INVENTORY','TRANSFER_DISC','Transfer discrepancy','${ids.user}');
      INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES ('${ids.role}','${ids.company}','DISC_APPROVER','Discrepancy approver','${ids.user}');
      INSERT INTO approval_policies(
        id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by
      ) VALUES (
        '${ids.policy}','${ids.company}','inventory','inventory.transfer.discrepancy.resolve',
        'WAREHOUSE','${ids.sourceWarehouse}','{}','2026-01-01Z','${ids.user}'
      );
      INSERT INTO stock_transfers(
        id,company_id,source_branch_id,source_warehouse_id,destination_branch_id,
        destination_warehouse_id,document_no,reason_code_id,correlation_id,created_by
      ) VALUES (
        '${ids.transfer}','${ids.company}','${ids.sourceBranch}','${ids.sourceWarehouse}',
        '${ids.destinationBranch}','${ids.destinationWarehouse}','TRF-DISC-1','${ids.reason}',
        'discrepancy-guard','${ids.user}'
      );
      INSERT INTO stock_transfer_items(
        id,company_id,stock_transfer_id,line_no,sku_id,sku_unit_id,source_stock_location_id,
        destination_stock_location_id,quantity,requested_qty_base,created_by
      ) VALUES (
        '${ids.transferItem}','${ids.company}','${ids.transfer}',1,'${ids.sku}','${ids.skuUnit}',
        '${ids.sourceLocation}','${ids.destinationLocation}',1.0000,1.0000,'${ids.user}'
      );
      INSERT INTO transfer_discrepancies(
        id,company_id,stock_transfer_id,stock_transfer_item_id,category,quantity_base,
        reason_code_id,notes,created_by
      ) VALUES (
        '${ids.discrepancy}','${ids.company}','${ids.transfer}','${ids.transferItem}',
        'SHORT_RECEIPT',1.0000,'${ids.reason}','Original evidence','${ids.user}'
      );
    `);
  }, 60_000);

  afterAll(async () => db.close());

  it('rejects updates to canonical discrepancy identity and evidence fields', async () => {
    await expect(
      db.exec(`UPDATE transfer_discrepancies
        SET quantity_base=2.0000,version_no=2 WHERE id='${ids.discrepancy}'`),
    ).rejects.toThrow(/evidence fields are immutable/u);
    const evidence = await db.query<{ quantity: string; version_no: number }>(`
      SELECT quantity_base::text AS quantity,version_no
      FROM transfer_discrepancies WHERE id='${ids.discrepancy}'
    `);
    expect(evidence.rows[0]).toEqual({ quantity: '1.0000', version_no: 1 });
  });

  it('rejects deletion of discrepancy evidence', async () => {
    await expect(
      db.exec(`DELETE FROM transfer_discrepancies WHERE id='${ids.discrepancy}'`),
    ).rejects.toThrow(/cannot be deleted/u);
    expect(
      await db
        .query<{ count: number }>(
          `SELECT count(*)::int AS count FROM transfer_discrepancies WHERE id='${ids.discrepancy}'`,
        )
        .then((result) => result.rows[0]!.count),
    ).toBe(1);
  });

  it('allows only the canonical approval and resolution lifecycle transitions', async () => {
    await db.exec(`
      INSERT INTO approval_requests(
        id,company_id,document_no,created_by,approval_policy_id,approval_policy_version_no,
        policy_snapshot_json,subject_type,subject_id,subject_version_no,action_code,scope_type,
        scope_id,proposed_payload_json,payload_schema_version,payload_hash,requested_by,
        requested_at,current_approver_role_id,step_started_at,correlation_id
      ) VALUES (
        '${ids.approval}','${ids.company}','APR-DISC-1','${ids.user}','${ids.policy}',1,'{}',
        'inventory.stock_transfer_discrepancy','${ids.discrepancy}',1,
        'inventory.transfer.discrepancy.resolve','WAREHOUSE','${ids.sourceWarehouse}','{}',1,
        '${'a'.repeat(64)}','${ids.user}','2026-09-28T00:00:00Z','${ids.role}',
        '2026-09-28T00:00:00Z','72000000-0000-4000-8000-000000000022'
      );
      UPDATE transfer_discrepancies
      SET status='PENDING_APPROVAL',approval_request_id='${ids.approval}',version_no=2
      WHERE id='${ids.discrepancy}';
      INSERT INTO transfer_discrepancy_resolutions(
        id,company_id,transfer_discrepancy_id,approval_request_id,resolution_code,
        quantity_base,resolved_at,resolved_by
      ) VALUES (
        '${ids.resolution}','${ids.company}','${ids.discrepancy}','${ids.approval}',
        'CONFIRM_SHORTAGE',1.0000,'2026-09-28T00:01:00Z','${ids.user}'
      );
      UPDATE transfer_discrepancies
      SET status='RESOLVED',resolved_at='2026-09-28T00:01:00Z',
        resolved_by='${ids.user}',version_no=3
      WHERE id='${ids.discrepancy}';
    `);
    const lifecycle = await db.query<{
      status: string;
      approval_request_id: string;
      version_no: number;
    }>(`
      SELECT status,approval_request_id,version_no
      FROM transfer_discrepancies WHERE id='${ids.discrepancy}'
    `);
    expect(lifecycle.rows[0]).toEqual({
      status: 'RESOLVED',
      approval_request_id: ids.approval,
      version_no: 3,
    });
  });

  it('keeps resolved discrepancy and append-only resolution evidence historically traceable', async () => {
    const trace = await db.query<{
      discrepancy_id: string;
      transfer_id: string;
      category: string;
      discrepancy_quantity: string;
      reason_code_id: string;
      approval_request_id: string;
      resolution_id: string;
      resolution_code: string;
      resolution_quantity: string;
      resolved_by: string;
    }>(`
      SELECT discrepancy.id AS discrepancy_id,
        discrepancy.stock_transfer_id AS transfer_id,discrepancy.category,
        discrepancy.quantity_base::text AS discrepancy_quantity,discrepancy.reason_code_id,
        discrepancy.approval_request_id,resolution.id AS resolution_id,
        resolution.resolution_code,resolution.quantity_base::text AS resolution_quantity,
        resolution.resolved_by
      FROM transfer_discrepancies discrepancy
      JOIN transfer_discrepancy_resolutions resolution
        ON resolution.company_id=discrepancy.company_id
        AND resolution.transfer_discrepancy_id=discrepancy.id
      WHERE discrepancy.id='${ids.discrepancy}'
    `);
    expect(trace.rows[0]).toEqual({
      discrepancy_id: ids.discrepancy,
      transfer_id: ids.transfer,
      category: 'SHORT_RECEIPT',
      discrepancy_quantity: '1.0000',
      reason_code_id: ids.reason,
      approval_request_id: ids.approval,
      resolution_id: ids.resolution,
      resolution_code: 'CONFIRM_SHORTAGE',
      resolution_quantity: '1.0000',
      resolved_by: ids.user,
    });
    await expect(
      db.exec(`UPDATE transfer_discrepancies
        SET notes='Rewritten',version_no=4 WHERE id='${ids.discrepancy}'`),
    ).rejects.toThrow(/evidence fields are immutable/u);
    await expect(
      db.exec(`UPDATE transfer_discrepancy_resolutions
        SET resolution_code='REWRITTEN' WHERE id='${ids.resolution}'`),
    ).rejects.toThrow(/append-only/u);
  });
});
