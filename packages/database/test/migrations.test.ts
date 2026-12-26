import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const migrationsDirectory = resolve(fileURLToPath(new URL('../migrations', import.meta.url)));
const ids = {
  companyA: '20000000-0000-4000-8000-000000000001',
  companyB: '20000000-0000-4000-8000-000000000002',
  userA: '20000000-0000-4000-8000-000000000003',
  userB: '20000000-0000-4000-8000-000000000004',
  branchA: '20000000-0000-4000-8000-000000000005',
  sessionA: '20000000-0000-4000-8000-000000000006',
  familyA: '20000000-0000-4000-8000-000000000007',
  tokenA: '20000000-0000-4000-8000-000000000008',
  tokenB: '20000000-0000-4000-8000-000000000009',
  tokenC: '20000000-0000-4000-8000-000000000010',
  audit: '20000000-0000-4000-8000-000000000011',
};

describe('F0-A through F2-A.6 SQL-first migrations', () => {
  const db = new PGlite({ extensions: { btree_gist } });

  beforeAll(async () => {
    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    expect(files).toEqual([
      '000001_organization_context.sql',
      '000002_identity_access_policy.sql',
      '000003_auth_session_mfa.sql',
      '000004_company_hostnames.sql',
      '000005_control_plane.sql',
      '000006_permission_catalog.sql',
      '000007_f0a_hardening_constraints.sql',
      '000008_f0b_approval_execution_foundation.sql',
      '000009_f1a_product_master_foundation.sql',
      '000010_f1a_reference_master_permissions.sql',
      '000011_f1a_product_sku_permissions.sql',
      '000012_f1a_sku_unit_conversion_approval.sql',
      '000013_f1a_barcode_assignment.sql',
      '000014_f2a_inventory_foundation.sql',
      '000015_f2a_stock_adjustment_workflow.sql',
      '000016_f2a_stock_adjustment_governance_reconciliation.sql',
      '000017_f2a_stock_opname_workflow.sql',
      '000018_f2a_transfer_workflow.sql',
      '000019_f2a_inventory_read_foundation.sql',
      '000020_f2a_transfer_discrepancy_immutability.sql',
      '000021_f2a_reservation_read.sql',
      '000022_f4_purchasing_core.sql',
      '000023_f4_purchasing_integrity.sql',
      '000024_customer_master_basic.sql',
      '000025_customer_contacts_addresses.sql',
      '000026_pricing_foundation.sql',
      '000027_pricing_version_lifecycle.sql',
      '000028_pricing_customer_contract.sql',
      '000029_public_catalog_visibility.sql',
      '000030_publication_permissions.sql',
      '000031_sales_read_foundation.sql',
      '000032_file_report_foundation.sql',
      '000033_migration_demo_product_sku.sql',
      '000034_stock_demo_report.sql',
      '000035_sales_rounding_adjustment.sql',
      '000036_sales_manual_permission_catalog.sql',
      '000037_sales_combined_limits.sql',
      '000038_sales_manual_proposals.sql',
      '000039_sales_demo_file_intents.sql',
      '000040_sales_demo_pickup_confirm.sql',
      '000041_sales_demo_manual_confirm.sql',
      '000042_sales_settlement_intent.sql',
      '000043_sales_reservation_policy.sql',
      '000044_sales_delivery_reservation.sql',
      '000045_sales_registered_cash_confirm.sql',
      '000046_sales_order_approval_recovery.sql',
      '000047_sales_approved_delivery_reservation.sql',
      '000048_delivery_read_foundation.sql',
      '000049_employee_profile_permissions.sql',
      '000050_employee_metadata_permission.sql',
      '000051_reason_code_read_permission.sql',
      '000052_reason_code_create_permission.sql',
      '000053_organization_creation_subjects.sql',
      '000054_organization_deactivation_permissions.sql',
      '000055_cash_session_read_foundation.sql',
      '000056_cash_session_open.sql',
      '000057_cash_ledger_count_foundation.sql',
      '000058_payment_receipt_foundation.sql',
      '000059_payment_allocation_ledgers.sql',
      '000060_payment_cash_posting.sql',
      '000061_payment_cash_drafts.sql',
      '000062_payment_configuration_proposals.sql',
      '000063_payment_cash_context_requires_approval.sql',
      '000064_sales_pickup_posting.sql',
      '000065_sales_runtime_activation.sql',
      '000066_sales_live_runtime.sql',
      '000067_payment_permission_catalog.sql',
      '000068_cash_session_close.sql',
      '000069_permission_catalog_gaps.sql',
      '000070_stock_location_permissions.sql',
      '000071_product_images.sql',
      '000072_user_password_change_required.sql',
      '000073_password_reset_requests.sql',
      '000074_document_sequence_proposals.sql',
      '000075_payment_method_create_permission.sql',
      '000076_document_prints.sql',
      '000077_sales_order_voids.sql',
      '000078_bank_create_permission.sql',
      '000079_payment_noncash_posting.sql',
      '000080_customer_credit_profiles.sql',
      '000081_sales_credit.sql',
      '000082_sales_delivery_posting.sql',
      '000083_delivery_orders_create.sql',
      '000084_delivery_order_prints.sql',
      '000085_sales_delivery_fee.sql',
      '000086_delivery_dispatch.sql',
      '000087_delivery_complete.sql',
      '000088_delivery_return.sql',
      '000089_product_returnable.sql',
      '000090_sales_return_request.sql',
      '000091_sales_return_receive.sql',
      '000092_sales_return_settle.sql',
      '000093_report_margin_permission.sql',
      '000094_sales_return_complete.sql',
      '000095_return_refund_transfer.sql',
      '000096_supplier_payable.sql',
      '000097_supplier_payment.sql',
      '000098_purchase_return.sql',
      '000099_customer_deposit_topup.sql',
      '000100_customer_deposit_apply.sql',
      '000101_customer_deposit_withdraw.sql',
      '000102_return_refund_deposit.sql',
      '000103_delivery_zones.sql',
      '000104_return_restocking_fee.sql',
      '000105_return_pickup.sql',
      '000106_template_import_customer.sql',
      '000107_template_import_product.sql',
      '000108_template_import_opening_stock.sql',
      '000109_template_import_opening_deposit.sql',
      '000110_template_import_opening_receivable.sql',
      '000111_template_import_supplier_payable.sql',
      '000112_database_marker_safe_json.sql',
      '000113_owner_direct_approval.sql',
    ]);
    // Preserve every locked F2-A inventory/catalog assertion at its original boundary.
    for (const file of files.filter((name) => name < '000022')) {
      await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
    }
  }, 60_000);

  afterAll(async () => db.close());

  it('creates only the approved F0-A through F2-A.6 table inventory', async () => {
    const result = await db.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    );
    expect(result.rows.map((row) => row.tablename)).toEqual([
      'approval_actions',
      'approval_policies',
      'approval_policy_steps',
      'approval_requests',
      'audit_logs',
      'auth_challenges',
      'barcode_registry',
      'branches',
      'brands',
      'categories',
      'companies',
      'company_hostnames',
      'company_settings',
      'counters',
      'employees',
      'idempotency_keys',
      'inventory_ledger',
      'inventory_postings',
      'outbox_events',
      'permissions',
      'product_skus',
      'products',
      'reason_codes',
      'refresh_token_families',
      'refresh_tokens',
      'role_permissions',
      'roles',
      'sku_units',
      'stock_adjustment_items',
      'stock_adjustments',
      'stock_balances',
      'stock_locations',
      'stock_opname_items',
      'stock_opnames',
      'stock_reservations',
      'stock_transfer_items',
      'stock_transfers',
      'transfer_discrepancies',
      'transfer_discrepancy_resolutions',
      'transfer_dispatch_items',
      'transfer_dispatches',
      'transfer_receipt_items',
      'transfer_receipts',
      'units',
      'user_mfa_factors',
      'user_mfa_recovery_codes',
      'user_roles',
      'user_scopes',
      'user_sessions',
      'users',
      'warehouses',
    ]);
    expect(
      result.rows.some((row) =>
        ['price_lists', 'product_publications', 'sales_orders', 'purchase_orders'].includes(
          row.tablename,
        ),
      ),
    ).toBe(false);
  });

  it('installs only the approved foundation through the F2-A closure permission catalog', async () => {
    const result = await db.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM permissions',
    );
    expect(result.rows[0]?.count).toBe(69);
    const approvals = await db.query<{ code: string }>(
      "SELECT code FROM permissions WHERE code LIKE 'approval.%' ORDER BY code",
    );
    expect(approvals.rows.map((row) => row.code)).toEqual([
      'approval.action.create',
      'approval.request.read',
    ]);
    const referenceMaster = await db.query<{ code: string }>(
      "SELECT code FROM permissions WHERE code LIKE 'master.%' ORDER BY code",
    );
    expect(referenceMaster.rows.map((row) => row.code)).toEqual([
      'master.brand.create',
      'master.brand.deactivate',
      'master.brand.read',
      'master.brand.update',
      'master.category.create',
      'master.category.deactivate',
      'master.category.read',
      'master.category.update',
      'master.product.create',
      'master.product.deactivate',
      'master.product.read',
      'master.product.update',
      'master.sku.create',
      'master.sku.deactivate',
      'master.sku.read',
      'master.sku.update',
      'master.sku_unit.create',
      'master.sku_unit.deactivate',
      'master.sku_unit.read',
      'master.sku_unit.update',
      'master.unit.create',
      'master.unit.deactivate',
      'master.unit.read',
      'master.unit.update',
    ]);
    const transfers = await db.query<{ code: string }>(
      "SELECT code FROM permissions WHERE code LIKE 'transfer.%' ORDER BY code",
    );
    expect(transfers.rows.map((row) => row.code)).toEqual([
      'transfer.cancel',
      'transfer.complete',
      'transfer.create',
      'transfer.discrepancy.resolve',
      'transfer.dispatch',
      'transfer.read',
      'transfer.receive',
      'transfer.request',
      'transfer.update',
    ]);
    const inventoryReads = await db.query<{ code: string }>(
      "SELECT code FROM permissions WHERE code IN ('inventory.balance.read','inventory.ledger.read','inventory.reservation.read') ORDER BY code",
    );
    expect(inventoryReads.rows.map((row) => row.code)).toEqual([
      'inventory.balance.read',
      'inventory.ledger.read',
      'inventory.reservation.read',
    ]);
  });

  it('installs the justified inventory read indexes without adding reporting tables', async () => {
    const indexes = await db.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname IN ('inventory_ledger_movement_time_idx','inventory_ledger_reference_time_idx','stock_balances_updated_cursor_idx','stock_reservations_updated_cursor_idx') ORDER BY indexname",
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      'inventory_ledger_movement_time_idx',
      'inventory_ledger_reference_time_idx',
      'stock_balances_updated_cursor_idx',
      'stock_reservations_updated_cursor_idx',
    ]);
  });

  it('removes persisted REJECTED from the canonical stock-adjustment status constraint', async () => {
    const constraint = await db.query<{ definition: string }>(`
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conname = 'stock_adjustments_status_ck'
    `);
    expect(constraint.rows[0]?.definition).toContain('PENDING_APPROVAL');
    expect(constraint.rows[0]?.definition).not.toContain('REJECTED');
  });

  it('does not seed approval business data or role assignments', async () => {
    const result = await db.query<{
      policies: number;
      requests: number;
      actions: number;
      role_permissions: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM approval_policies) AS policies,
        (SELECT count(*)::int FROM approval_requests) AS requests,
        (SELECT count(*)::int FROM approval_actions) AS actions,
        (SELECT count(*)::int FROM role_permissions) AS role_permissions
    `);
    expect(result.rows[0]).toEqual({
      policies: 0,
      requests: 0,
      actions: 0,
      role_permissions: 0,
    });
  });

  it('enforces company boundaries at database foreign keys', async () => {
    await db.exec(`
      INSERT INTO companies(id, code, name) VALUES
        ('${ids.companyA}', 'A', 'Company A'), ('${ids.companyB}', 'B', 'Company B');
      INSERT INTO users(id, company_id, username, account_status, created_by) VALUES
        ('${ids.userA}', '${ids.companyA}', 'owner-a', 'ACTIVE', '${ids.userA}'),
        ('${ids.userB}', '${ids.companyB}', 'owner-b', 'ACTIVE', '${ids.userB}');
      INSERT INTO branches(id, company_id, code, name, address_json, created_by)
        VALUES ('${ids.branchA}', '${ids.companyA}', 'A1', 'Branch A1', '{}', '${ids.userA}');
    `);
    await expect(
      db.exec(`INSERT INTO warehouses(
        id, company_id, branch_id, code, name, address_json, created_by
      ) VALUES (
        '20000000-0000-4000-8000-000000000099', '${ids.companyB}', '${ids.branchA}',
        'BAD', 'Cross tenant', '{}', '${ids.userB}'
      )`),
    ).rejects.toThrow();
  });

  it('prevents a refresh lineage fork', async () => {
    await db.exec(`
      INSERT INTO user_sessions(
        id, company_id, user_id, client_type, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, csrf_token_hash, created_by
      ) VALUES (
        '${ids.sessionA}', '${ids.companyA}', '${ids.userA}', 'OPERATIONS_WEB', now(), now(),
        now() + interval '1 hour', now() + interval '1 day', repeat('a',64), '${ids.userA}'
      );
      INSERT INTO refresh_token_families(
        id, company_id, user_session_id, latest_sequence_no, absolute_expires_at, created_by
      ) VALUES (
        '${ids.familyA}', '${ids.companyA}', '${ids.sessionA}', 1, now() + interval '1 day', '${ids.userA}'
      );
      INSERT INTO refresh_tokens(
        id, company_id, refresh_token_family_id, sequence_no, token_hash, token_hash_key_id,
        issued_at, expires_at
      ) VALUES (
        '${ids.tokenA}', '${ids.companyA}', '${ids.familyA}', 1, repeat('b',64), 'test-hmac-v1',
        now(), now() + interval '1 day'
      );
      INSERT INTO refresh_tokens(
        id, company_id, refresh_token_family_id, sequence_no, parent_refresh_token_id,
        token_hash, token_hash_key_id, issued_at, expires_at
      ) VALUES (
        '${ids.tokenB}', '${ids.companyA}', '${ids.familyA}', 2, '${ids.tokenA}',
        repeat('c',64), 'test-hmac-v1', now(), now() + interval '1 day'
      );
    `);
    await expect(
      db.exec(`INSERT INTO refresh_tokens(
        id, company_id, refresh_token_family_id, sequence_no, parent_refresh_token_id,
        token_hash, token_hash_key_id, issued_at, expires_at
      ) VALUES (
        '${ids.tokenC}', '${ids.companyA}', '${ids.familyA}', 3, '${ids.tokenA}',
        repeat('d',64), 'test-hmac-v1', now(), now() + interval '1 day'
      )`),
    ).rejects.toThrow();
  });

  it('enforces session/family/token expiry boundaries and contiguous lineage', async () => {
    await expect(
      db.exec(`INSERT INTO refresh_token_families(
        id,company_id,user_session_id,latest_sequence_no,absolute_expires_at,created_by
      ) VALUES (
        '20000000-0000-4000-8000-000000000018','${ids.companyA}','${ids.sessionA}',1,
        now()+interval '2 days','${ids.userA}'
      )`),
    ).rejects.toThrow('must not exceed session expiry');
    await expect(
      db.exec(`INSERT INTO refresh_tokens(
        id,company_id,refresh_token_family_id,sequence_no,parent_refresh_token_id,
        token_hash,token_hash_key_id,issued_at,expires_at
      ) VALUES (
        '20000000-0000-4000-8000-000000000019','${ids.companyA}','${ids.familyA}',4,
        '${ids.tokenB}',repeat('8',64),'test-hmac-v1',now(),now()+interval '1 hour'
      )`),
    ).rejects.toThrow('must follow its parent');
  });

  it('rejects incomplete selected-session hierarchy at the database boundary', async () => {
    await expect(
      db.exec(`INSERT INTO user_sessions(
        id, company_id, user_id, client_type, auth_time, last_seen_at,
        idle_expires_at, absolute_expires_at, csrf_token_hash, selected_warehouse_id, created_by
      ) VALUES (
        '20000000-0000-4000-8000-000000000012', '${ids.companyA}', '${ids.userA}',
        'OPERATIONS_WEB', now(), now(), now() + interval '1 hour', now() + interval '1 day',
        repeat('f',64), '20000000-0000-4000-8000-000000000099', '${ids.userA}'
      )`),
    ).rejects.toThrow();
  });

  it('rejects a selected counter whose default warehouse differs from the session warehouse', async () => {
    const warehouseOne = '20000000-0000-4000-8000-000000000014';
    const warehouseTwo = '20000000-0000-4000-8000-000000000015';
    const counter = '20000000-0000-4000-8000-000000000016';
    await db.exec(`
      INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
        ('${warehouseOne}','${ids.companyA}','${ids.branchA}','W1','Warehouse 1','{}','${ids.userA}'),
        ('${warehouseTwo}','${ids.companyA}','${ids.branchA}','W2','Warehouse 2','{}','${ids.userA}');
      INSERT INTO counters(id,company_id,branch_id,code,name,default_warehouse_id,created_by)
      VALUES ('${counter}','${ids.companyA}','${ids.branchA}','C1','Counter 1','${warehouseOne}','${ids.userA}');
    `);
    await expect(
      db.exec(`INSERT INTO user_sessions(
        id,company_id,user_id,client_type,auth_time,last_seen_at,idle_expires_at,
        absolute_expires_at,selected_branch_id,selected_warehouse_id,selected_counter_id,
        csrf_token_hash,created_by
      ) VALUES (
        '20000000-0000-4000-8000-000000000017','${ids.companyA}','${ids.userA}',
        'OPERATIONS_WEB',now(),now(),now()+interval '1 hour',now()+interval '1 day',
        '${ids.branchA}','${warehouseTwo}','${counter}',repeat('9',64),'${ids.userA}'
      )`),
    ).rejects.toThrow();
  });

  it('rejects overlapping effective intervals for the same user and role', async () => {
    const roleId = '20000000-0000-4000-8000-000000000013';
    await db.exec(`
      INSERT INTO roles(id, company_id, code, name, created_by)
      VALUES ('${roleId}', '${ids.companyA}', 'OVERLAP_TEST', 'Overlap test', '${ids.userA}');
      INSERT INTO user_roles(company_id, user_id, role_id, effective_from, effective_to, created_by)
      VALUES (
        '${ids.companyA}', '${ids.userA}', '${roleId}',
        '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', '${ids.userA}'
      );
    `);
    await expect(
      db.exec(`INSERT INTO user_roles(
        company_id, user_id, role_id, effective_from, effective_to, created_by
      ) VALUES (
        '${ids.companyA}', '${ids.userA}', '${roleId}',
        '2026-01-15T00:00:00Z', '2026-03-01T00:00:00Z', '${ids.userA}'
      )`),
    ).rejects.toThrow('must not overlap');
  });

  it('makes audit rows append-only', async () => {
    await db.exec(`INSERT INTO audit_logs(
      id, company_id, occurred_at, actor_user_id, actor_type, action, entity_type,
      entity_id, entry_hash
    ) VALUES (
      '${ids.audit}', '${ids.companyA}', now(), '${ids.userA}', 'USER', 'test.created',
      'test', '${ids.audit}', repeat('e',64)
    )`);
    await expect(
      db.exec(`UPDATE audit_logs SET action='tampered' WHERE id='${ids.audit}'`),
    ).rejects.toThrow('append-only');
  });
});

describe('F4 forward-only additive migration boundary', () => {
  it('adds only approved Purchasing tables and catalog without business defaults or grants', async () => {
    const db = new PGlite({ extensions: { btree_gist } });
    try {
      const files = (await readdir(migrationsDirectory))
        .filter((file) => file.endsWith('.sql'))
        .sort();
      for (const file of files.filter((name) => name < '000022')) {
        await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
      }
      const before = (
        await db.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public'",
        )
      ).rows.map((row) => row.tablename);
      for (const file of files.filter((name) => name >= '000022' && name < '000024')) {
        await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
      }
      const after = (
        await db.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public'",
        )
      ).rows.map((row) => row.tablename);
      expect(after.filter((table) => !before.includes(table)).sort()).toEqual([
        'document_number_allocations',
        'document_sequence_periods',
        'document_sequences',
        'goods_receipt_discrepancies',
        'goods_receipt_items',
        'goods_receipt_policy_evidence',
        'goods_receipt_reversal_items',
        'goods_receipt_reversals',
        'goods_receipts',
        'purchase_order_communications',
        'purchase_order_items',
        'purchase_orders',
        'purchase_return_physical_evidence',
        'purchasing_configurations',
        'sku_receipt_policies',
        'supplier_contacts',
        'supplier_invoice_items',
        'supplier_invoices',
        'suppliers',
      ]);
      expect(before.every((table) => after.includes(table))).toBe(true);
      expect(
        (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM permissions'))
          .rows[0]?.count,
      ).toBe(98);
      for (const table of [
        'companies',
        'roles',
        'role_permissions',
        'approval_policies',
        'purchasing_configurations',
        'document_sequences',
        'sku_receipt_policies',
      ]) {
        expect(
          (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM ' + table)).rows[0]
            ?.count,
        ).toBe(0);
      }
    } finally {
      await db.close();
    }
  }, 60000);
});

describe('Batch 1A.1 forward-only Customer Master boundary', () => {
  it('adds only two canonical master tables and six permissions without grants, customer/type seeds or ledger effects', async () => {
    const db = new PGlite({ extensions: { btree_gist } });
    try {
      const files = (await readdir(migrationsDirectory))
        .filter((file) => file.endsWith('.sql'))
        .sort();
      for (const file of files.filter((name) => name < '000024'))
        await db.exec(await readFile(resolve(migrationsDirectory, file), 'utf8'));
      const before = (
        await db.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public'",
        )
      ).rows.map((row) => row.tablename);
      await db.exec(
        await readFile(resolve(migrationsDirectory, '000024_customer_master_basic.sql'), 'utf8'),
      );
      const after = (
        await db.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname='public'",
        )
      ).rows.map((row) => row.tablename);
      expect(after.filter((table) => !before.includes(table)).sort()).toEqual([
        'customer_types',
        'customers',
      ]);
      expect(before.every((table) => after.includes(table))).toBe(true);
      expect(
        (
          await db.query<{ code: string }>(
            "SELECT code FROM permissions WHERE code LIKE 'master.customer%' ORDER BY code",
          )
        ).rows.map((row) => row.code),
      ).toEqual([
        'master.customer.create',
        'master.customer.read',
        'master.customer.update',
        'master.customer_type.create',
        'master.customer_type.read',
        'master.customer_type.update',
      ]);
      for (const table of [
        'companies',
        'users',
        'roles',
        'role_permissions',
        'user_scopes',
        'customer_types',
        'customers',
        'approval_policies',
        'inventory_ledger',
        'stock_balances',
        'goods_receipts',
        'supplier_invoices',
      ])
        expect(
          (await db.query<{ n: number }>('SELECT count(*)::int n FROM ' + table)).rows[0]?.n,
        ).toBe(0);
    } finally {
      await db.close();
    }
  }, 60_000);
});
