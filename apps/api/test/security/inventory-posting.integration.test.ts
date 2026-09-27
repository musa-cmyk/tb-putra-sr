import { randomUUID } from 'node:crypto';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { createTestDatabase } from '@tbpsr/testing';
import { sql, type Transaction } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActorContext } from '../../src/common/contracts.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import {
  InventoryPostingService,
  type InventoryPostingCommand,
} from '../../src/modules/inventory/inventory-posting.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

const ids = {
  company: '61000000-0000-4000-8000-000000000001',
  otherCompany: '61000000-0000-4000-8000-000000000002',
  user: '61000000-0000-4000-8000-000000000003',
  otherUser: '61000000-0000-4000-8000-000000000004',
  branch: '61000000-0000-4000-8000-000000000005',
  otherBranch: '61000000-0000-4000-8000-000000000006',
  warehouse: '61000000-0000-4000-8000-000000000007',
  otherWarehouse: '61000000-0000-4000-8000-000000000008',
  location: '61000000-0000-4000-8000-000000000009',
  transitLocation: '61000000-0000-4000-8000-000000000035',
  inactiveLocation: '61000000-0000-4000-8000-000000000010',
  otherLocation: '61000000-0000-4000-8000-000000000011',
  category: '61000000-0000-4000-8000-000000000012',
  otherCategory: '61000000-0000-4000-8000-000000000013',
  baseUnit: '61000000-0000-4000-8000-000000000014',
  alternateUnit: '61000000-0000-4000-8000-000000000015',
  futureUnit: '61000000-0000-4000-8000-000000000016',
  inactiveUnit: '61000000-0000-4000-8000-000000000017',
  otherUnit: '61000000-0000-4000-8000-000000000018',
  product: '61000000-0000-4000-8000-000000000019',
  otherProduct: '61000000-0000-4000-8000-000000000020',
  sku: '61000000-0000-4000-8000-000000000021',
  otherSku: '61000000-0000-4000-8000-000000000022',
  baseSkuUnit: '61000000-0000-4000-8000-000000000023',
  alternateSkuUnit: '61000000-0000-4000-8000-000000000024',
  futureSkuUnit: '61000000-0000-4000-8000-000000000025',
  inactiveSkuUnit: '61000000-0000-4000-8000-000000000026',
  otherSkuUnit: '61000000-0000-4000-8000-000000000027',
  reason: '61000000-0000-4000-8000-000000000028',
  approverRole: '61000000-0000-4000-8000-000000000029',
  approvalPolicy: '61000000-0000-4000-8000-000000000030',
  pendingApproval: '61000000-0000-4000-8000-000000000031',
  pendingSkuUnit: '61000000-0000-4000-8000-000000000032',
  inactiveSku: '61000000-0000-4000-8000-000000000033',
  inactiveBaseSkuUnit: '61000000-0000-4000-8000-000000000034',
} as const;

class FailingAuditService extends AuditService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<AuditService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected inventory audit failure'));
  }
}

class FailingOutboxService extends OutboxService {
  override append(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<OutboxService['append']>[1],
  ): Promise<string> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected inventory outbox failure'));
  }
}

class FailingIdempotencyService extends IdempotencyService {
  override complete(
    transaction: Transaction<DatabaseSchema>,
    input: Parameters<IdempotencyService['complete']>[1],
  ): Promise<void> {
    void transaction;
    void input;
    return Promise.reject(new Error('injected inventory idempotency failure'));
  }
}

describe('F2-A.2 canonical inventory posting service', () => {
  let db: Database;
  let close: () => Promise<void>;
  let service: InventoryPostingService;
  const actor: ActorContext = {
    companyId: ids.company,
    userId: ids.user,
    sessionId: randomUUID(),
    securityEpoch: 1,
    requestId: randomUUID(),
  };

  function command(overrides: Partial<InventoryPostingCommand> = {}): InventoryPostingCommand {
    return {
      posting_type: 'PURCHASE_RECEIPT',
      movement_type: 'PURCHASE_RECEIPT',
      stock_location_id: ids.location,
      sku_id: ids.sku,
      quantity: '1.0000',
      occurred_at: '2026-09-20T08:00:00.000Z',
      reference_type: 'PURCHASE_RECEIPT',
      reference_id: randomUUID(),
      reference_line_id: randomUUID(),
      ...overrides,
    };
  }

  async function counts(referenceId: string): Promise<{
    postings: number;
    ledger: number;
    audits: number;
    outbox: number;
  }> {
    const result = await sql<{
      postings: number;
      ledger: number;
      audits: number;
      outbox: number;
    }>`SELECT
      (SELECT count(*)::int FROM inventory_postings
        WHERE company_id=${ids.company} AND reference_id=${referenceId}) AS postings,
      (SELECT count(*)::int FROM inventory_ledger
        WHERE company_id=${ids.company} AND reference_id=${referenceId}) AS ledger,
      (SELECT count(*)::int FROM audit_logs
        WHERE company_id=${ids.company} AND entity_type='inventory_posting'
          AND after_json->>'reference_id'=${referenceId}) AS audits,
      (SELECT count(*)::int FROM outbox_events
        WHERE company_id=${ids.company} AND event_type='inventory.posting.created'
          AND payload_json->>'reference_id'=${referenceId}) AS outbox`.execute(db);
    return result.rows[0]!;
  }

  beforeAll(async () => {
    ({ database: db, close } = await createTestDatabase());
    service = new InventoryPostingService(
      db,
      new AuditService(),
      new IdempotencyService(),
      new OutboxService(),
    );
    await sql`INSERT INTO companies(id,code,name) VALUES
      (${ids.company},'F2A2','F2-A.2 Tenant'),
      (${ids.otherCompany},'F2A2-OTHER','Other Tenant')`.execute(db);
    await sql`INSERT INTO users(id,company_id,username,account_status,active,created_by) VALUES
      (${ids.user},${ids.company},'inventory-system','ACTIVE',true,${ids.user}),
      (${ids.otherUser},${ids.otherCompany},'other-inventory','ACTIVE',true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES
      (${ids.branch},${ids.company},'MAIN','Main branch','{}',${ids.user}),
      (${ids.otherBranch},${ids.otherCompany},'OTHER','Other branch','{}',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO warehouses(id,company_id,branch_id,code,name,address_json,created_by) VALUES
      (${ids.warehouse},${ids.company},${ids.branch},'MAIN','Main warehouse','{}',${ids.user}),
      (${ids.otherWarehouse},${ids.otherCompany},${ids.otherBranch},'OTHER','Other warehouse','{}',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO categories(id,company_id,code,name,created_by) VALUES
      (${ids.category},${ids.company},'TOOLS','Tools',${ids.user}),
      (${ids.otherCategory},${ids.otherCompany},'TOOLS','Other Tools',${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO units(id,company_id,code,name,dimension,decimal_scale,created_by) VALUES
      (${ids.baseUnit},${ids.company},'PCS','Piece','COUNT',4,${ids.user}),
      (${ids.alternateUnit},${ids.company},'BOX','Box','COUNT',2,${ids.user}),
      (${ids.futureUnit},${ids.company},'PAL','Pallet','COUNT',0,${ids.user}),
      (${ids.inactiveUnit},${ids.company},'CRT','Crate','COUNT',0,${ids.user}),
      (${ids.otherUnit},${ids.otherCompany},'PCS','Piece','COUNT',4,${ids.otherUser})`.execute(db);
    await sql`INSERT INTO products(id,company_id,code,name,category_id,created_by) VALUES
      (${ids.product},${ids.company},'PRODUCT','Product',${ids.category},${ids.user}),
      (${ids.otherProduct},${ids.otherCompany},'PRODUCT','Other Product',${ids.otherCategory},${ids.otherUser})`.execute(
      db,
    );
    await db.transaction().execute(async (transaction) => {
      await sql`INSERT INTO product_skus(id,company_id,product_id,sku,base_unit_id,created_by) VALUES
        (${ids.sku},${ids.company},${ids.product},'SKU-1',${ids.baseUnit},${ids.user}),
        (${ids.inactiveSku},${ids.company},${ids.product},'SKU-OFF',${ids.baseUnit},${ids.user}),
        (${ids.otherSku},${ids.otherCompany},${ids.otherProduct},'SKU-1',${ids.otherUnit},${ids.otherUser})`.execute(
        transaction,
      );
      await sql`INSERT INTO sku_units(
        id,company_id,sku_id,unit_id,conversion_to_base,effective_from,created_by
      ) VALUES
        (${ids.baseSkuUnit},${ids.company},${ids.sku},${ids.baseUnit},1,'2026-01-01Z',${ids.user}),
        (${ids.inactiveBaseSkuUnit},${ids.company},${ids.inactiveSku},${ids.baseUnit},1,'2026-01-01Z',${ids.user}),
        (${ids.otherSkuUnit},${ids.otherCompany},${ids.otherSku},${ids.otherUnit},1,'2026-01-01Z',${ids.otherUser})`.execute(
        transaction,
      );
    });
    await sql`UPDATE product_skus SET active=false,version_no=version_no+1,updated_by=${ids.user}
      WHERE id=${ids.inactiveSku}`.execute(db);
    await sql`INSERT INTO sku_units(
      id,company_id,sku_id,unit_id,conversion_to_base,effective_from,active,created_by
    ) VALUES
      (${ids.alternateSkuUnit},${ids.company},${ids.sku},${ids.alternateUnit},2.5,'2026-01-01Z',true,${ids.user}),
      (${ids.futureSkuUnit},${ids.company},${ids.sku},${ids.futureUnit},1.33333333,'2027-01-01Z',true,${ids.user}),
      (${ids.inactiveSkuUnit},${ids.company},${ids.sku},${ids.inactiveUnit},6,'2026-01-01Z',false,${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO stock_locations(
      id,company_id,branch_id,warehouse_id,location_type,code,name,sellable,active,created_by
    ) VALUES
      (${ids.location},${ids.company},${ids.branch},${ids.warehouse},'WAREHOUSE','MAIN','Main',true,true,${ids.user}),
      (${ids.transitLocation},${ids.company},NULL,NULL,'IN_TRANSIT','IN-TRANSIT','In Transit',false,true,${ids.user}),
      (${ids.inactiveLocation},${ids.company},${ids.branch},${ids.warehouse},'WAREHOUSE','OFF','Inactive',false,false,${ids.user}),
      (${ids.otherLocation},${ids.otherCompany},${ids.otherBranch},${ids.otherWarehouse},'WAREHOUSE','OTHER','Other',true,true,${ids.otherUser})`.execute(
      db,
    );
    await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES (${ids.reason},${ids.company},'INVENTORY','CORRECTION','Correction',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by)
      VALUES (${ids.approverRole},${ids.company},'INVENTORY_APPROVER','Inventory Approver',${ids.user})`.execute(
      db,
    );
    await sql`INSERT INTO approval_policies(
      id,company_id,module,action_code,scope_type,scope_id,condition_json,
      effective_from,created_by
    ) VALUES (
      ${ids.approvalPolicy},${ids.company},'MASTER_DATA','SKU_UNIT_CREATE','COMPANY',
      ${ids.company},'{}','2026-01-01Z',${ids.user}
    )`.execute(db);
    await sql`INSERT INTO approval_requests(
      id,company_id,document_no,status,created_by,approval_policy_id,
      approval_policy_version_no,policy_snapshot_json,subject_type,subject_id,
      subject_version_no,action_code,scope_type,scope_id,proposed_payload_json,
      payload_schema_version,payload_hash,requested_by,requested_at,current_step_no,
      current_approver_role_id,step_started_at,correlation_id
    ) VALUES (
      ${ids.pendingApproval},${ids.company},'APR-PENDING-SKU-UNIT','PENDING',${ids.user},
      ${ids.approvalPolicy},1,'{}','SKU_UNIT_CONVERSION',${ids.sku},1,'SKU_UNIT_CREATE',
      'COMPANY',${ids.company},${JSON.stringify({ proposed_sku_unit_id: ids.pendingSkuUnit })}::jsonb,
      1,${'0'.repeat(64)},${ids.user},'2026-09-19Z',1,${ids.approverRole},
      '2026-09-19Z',${randomUUID()}
    )`.execute(db);
  }, 60_000);

  afterAll(async () => close());

  it('posts exact base quantities, creates and versions the balance, audit, outbox, and reads', async () => {
    const openingReference = randomUUID();
    const opening = await service.post(
      actor,
      'opening-001',
      command({
        posting_type: 'OPENING_BALANCE',
        movement_type: 'OPENING_BALANCE',
        quantity: '10.1250',
        reference_type: 'MIGRATION',
        reference_id: openingReference,
        source_system: ' legacy_tbpsr ',
        external_id: 'OPENING-001',
      }),
    );
    expect(opening).toMatchObject({
      quantity_base: '10.1250',
      balance: { on_hand: '10.1250', reserved: '0.0000', available: '10.1250', version_no: 1 },
    });
    const receipt = await service.post(actor, 'receipt-001', command({ quantity: '1.2345' }));
    expect(receipt).toMatchObject({
      quantity_base: '1.2345',
      balance: { on_hand: '11.3595', version_no: 2 },
    });
    expect(await counts(openingReference)).toEqual({
      postings: 1,
      ledger: 1,
      audits: 1,
      outbox: 1,
    });
    const duplicateOpening = command({
      posting_type: 'OPENING_BALANCE',
      movement_type: 'OPENING_BALANCE',
      reference_type: 'MIGRATION',
      source_system: 'LEGACY_TBPSR',
      external_id: 'OPENING-001',
    });
    await expect(service.post(actor, 'opening-duplicate', duplicateOpening)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    expect(await counts(duplicateOpening.reference_id)).toEqual({
      postings: 0,
      ledger: 0,
      audits: 0,
      outbox: 0,
    });
    const balance = await service.warehouseBalance(ids.company, ids.warehouse, ids.sku);
    expect(balance).toMatchObject({ on_hand: '11.3595', reserved: '0.0000', available: '11.3595' });
    expect(await service.ledgerHistory(ids.company, ids.warehouse, ids.sku)).toHaveLength(2);
    expect(
      await service.sourceReconciliation(ids.company, 'MIGRATION', openingReference),
    ).toHaveLength(1);
  });

  it('posts an exact zero-sum transfer pair atomically and rejects a mismatched pair', async () => {
    const referenceId = randomUUID();
    await service.post(
      actor,
      `transfer-opening-${referenceId}`,
      command({
        posting_type: 'OPENING_BALANCE',
        movement_type: 'OPENING_BALANCE',
        quantity: '2.0000',
        reference_type: 'MIGRATION',
        reference_id: randomUUID(),
        source_system: 'F2A5_TEST',
        external_id: referenceId,
      }),
    );
    const paired = await db.transaction().execute((transaction) =>
      service.postTransferPairsWithinTransaction(
        transaction,
        actor,
        `transfer-pair-${referenceId}`,
        [
          {
            outbound: command({
              posting_type: 'TRANSFER_DISPATCH',
              movement_type: 'TRANSFER_OUT',
              stock_location_id: ids.location,
              sku_unit_id: ids.baseSkuUnit,
              quantity: '2.0000',
              reference_type: 'TRANSFER_DISPATCH',
              reference_id: referenceId,
              reference_line_id: randomUUID(),
            }),
            inbound: command({
              posting_type: 'TRANSFER_DISPATCH',
              movement_type: 'TRANSFER_IN',
              stock_location_id: ids.transitLocation,
              sku_unit_id: ids.baseSkuUnit,
              quantity: '2.0000',
              reference_type: 'TRANSFER_DISPATCH',
              reference_id: referenceId,
              reference_line_id: null,
            }),
          },
        ].map((pair) => ({
          ...pair,
          inbound: { ...pair.inbound, reference_line_id: pair.outbound.reference_line_id },
        })),
      ),
    );
    expect(paired.lines.map((line) => line.quantity_base)).toEqual(['-2.0000', '2.0000']);
    const conservation = await sql<{
      quantity: string;
    }>`SELECT sum(qty_delta_base)::text AS quantity
      FROM inventory_ledger WHERE company_id=${ids.company} AND reference_type='TRANSFER_DISPATCH'
        AND reference_id=${referenceId}`.execute(db);
    expect(conservation.rows[0]?.quantity).toBe('0.0000');

    await expect(
      db.transaction().execute((transaction) =>
        service.postTransferPairsWithinTransaction(transaction, actor, randomUUID(), [
          {
            outbound: command({
              posting_type: 'TRANSFER_DISPATCH',
              movement_type: 'TRANSFER_OUT',
              stock_location_id: ids.location,
              quantity: '1.0000',
            }),
            inbound: command({
              posting_type: 'TRANSFER_DISPATCH',
              movement_type: 'TRANSFER_IN',
              stock_location_id: ids.transitLocation,
              quantity: '2.0000',
            }),
          },
        ]),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('uses only effective canonical SKU-unit revisions and preserves exact conversion', async () => {
    const converted = await service.post(
      actor,
      'alternate-001',
      command({ sku_unit_id: ids.alternateSkuUnit, quantity: '1.20' }),
    );
    expect(converted).toMatchObject({
      sku_unit_id: ids.alternateSkuUnit,
      quantity_input: '1.2',
      quantity_base: '3.0000',
      balance: { on_hand: '14.3595', version_no: 5 },
    });
    await expect(
      service.post(
        actor,
        'future-conversion',
        command({ sku_unit_id: ids.futureSkuUnit, quantity: '1' }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(
        actor,
        'pending-conversion',
        command({ sku_unit_id: ids.pendingSkuUnit, quantity: '1' }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(
        actor,
        'inactive-conversion',
        command({ sku_unit_id: ids.inactiveSkuUnit, quantity: '1' }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(
        actor,
        'unit-scale-conversion',
        command({ sku_unit_id: ids.alternateSkuUnit, quantity: '0.001' }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.post(
        actor,
        'inexact-conversion',
        command({
          sku_unit_id: ids.futureSkuUnit,
          quantity: '1',
          occurred_at: '2027-01-02T00:00:00Z',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('derives deterministic stock-out signs and enforces default negative-stock blocking', async () => {
    const result = await service.post(
      actor,
      'sale-issue-001',
      command({
        posting_type: 'SALE_ISSUE',
        movement_type: 'SALE_ISSUE',
        quantity: '4.0000',
        reference_type: 'SALE',
      }),
    );
    expect(result.quantity_base).toBe('-4.0000');
    expect(result.balance.on_hand).toBe('10.3595');
    const excessive = command({
      posting_type: 'SALE_ISSUE',
      movement_type: 'SALE_ISSUE',
      quantity: '20.0000',
      reference_type: 'SALE',
    });
    await expect(service.post(actor, 'sale-issue-negative', excessive)).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      ruleCode: 'BR-06.03',
    });
    expect(await counts(excessive.reference_id)).toEqual({
      postings: 0,
      ledger: 0,
      audits: 0,
      outbox: 0,
    });
    await expect(
      service.post(
        actor,
        'negative-out-magnitude',
        command({
          posting_type: 'SALE_ISSUE',
          movement_type: 'SALE_ISSUE',
          quantity: '-1',
          reference_type: 'SALE',
        }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('replays identical idempotency safely and rejects changed keys and duplicate sources', async () => {
    const source = command({ quantity: '2.0000' });
    const first = await service.post(actor, 'replay-001', source);
    expect(await service.post(actor, 'replay-001', source)).toEqual(first);
    await expect(
      service.post(actor, 'replay-001', { ...source, quantity: '3.0000' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(service.post(actor, 'replay-other-key', source)).rejects.toMatchObject({
      code: 'STATE_CONFLICT',
    });
    const result = await counts(source.reference_id);
    expect(result).toEqual({ postings: 1, ledger: 1, audits: 1, outbox: 1 });
  });

  it('fails cross-company and inactive references closed without stock effects', async () => {
    const before = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM inventory_ledger`.execute(db);
    await expect(
      service.post(actor, 'cross-location', command({ stock_location_id: ids.otherLocation })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(actor, 'cross-sku', command({ sku_id: ids.otherSku })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(actor, 'inactive-sku', command({ sku_id: ids.inactiveSku })),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    await expect(
      service.post(
        actor,
        'inactive-location',
        command({ stock_location_id: ids.inactiveLocation }),
      ),
    ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    const after = await sql<{
      count: number;
    }>`SELECT count(*)::int AS count FROM inventory_ledger`.execute(db);
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  it('rolls back ledger, balance, evidence, and idempotency on injected control-plane failures', async () => {
    for (const [suffix, failingService] of [
      [
        'audit',
        new InventoryPostingService(
          db,
          new FailingAuditService(),
          new IdempotencyService(),
          new OutboxService(),
        ),
      ],
      [
        'outbox',
        new InventoryPostingService(
          db,
          new AuditService(),
          new IdempotencyService(),
          new FailingOutboxService(),
        ),
      ],
      [
        'idempotency',
        new InventoryPostingService(
          db,
          new AuditService(),
          new FailingIdempotencyService(),
          new OutboxService(),
        ),
      ],
    ] as const) {
      const source = command();
      await expect(failingService.post(actor, `failure-${suffix}`, source)).rejects.toThrow(
        `injected inventory ${suffix} failure`,
      );
      expect(await counts(source.reference_id)).toEqual({
        postings: 0,
        ledger: 0,
        audits: 0,
        outbox: 0,
      });
      const idempotency = await sql<{ count: number }>`SELECT count(*)::int AS count
        FROM idempotency_keys WHERE company_id=${ids.company} AND key_value=${`failure-${suffix}`}`.execute(
        db,
      );
      expect(idempotency.rows[0]?.count).toBe(0);
    }
  });

  it('rolls back headers and balances when ledger or balance persistence fails', async () => {
    const ledgerFailure = command({
      posting_type: 'STOCK_ADJUSTMENT',
      movement_type: 'ADJUSTMENT_IN',
      reason_code_id: null,
      reference_type: 'STOCK_ADJUSTMENT',
    });
    await expect(service.post(actor, 'ledger-failure', ledgerFailure)).rejects.toThrow();
    expect(await counts(ledgerFailure.reference_id)).toEqual({
      postings: 0,
      ledger: 0,
      audits: 0,
      outbox: 0,
    });

    await sql`CREATE OR REPLACE FUNCTION fail_test_balance_write() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected balance failure'; END; $$`.execute(db);
    await sql`CREATE TRIGGER test_balance_failure BEFORE UPDATE ON stock_balances
      FOR EACH ROW EXECUTE FUNCTION fail_test_balance_write()`.execute(db);
    const balanceFailure = command();
    try {
      await expect(service.post(actor, 'balance-failure', balanceFailure)).rejects.toThrow(
        'injected balance failure',
      );
    } finally {
      await sql`DROP TRIGGER test_balance_failure ON stock_balances`.execute(db);
      await sql`DROP FUNCTION fail_test_balance_write()`.execute(db);
    }
    expect(await counts(balanceFailure.reference_id)).toEqual({
      postings: 0,
      ledger: 0,
      audits: 0,
      outbox: 0,
    });
  });

  it('accepts valid different source lines while preserving immutable ledger evidence', async () => {
    const referenceId = randomUUID();
    const first = await service.post(actor, 'line-1', command({ reference_id: referenceId }));
    await service.post(
      actor,
      'line-2',
      command({ reference_id: referenceId, reference_line_id: randomUUID() }),
    );
    expect((await counts(referenceId)).ledger).toBe(2);
    await expect(
      sql`UPDATE inventory_ledger SET qty_delta_base=99 WHERE id=${first.ledger_id}`.execute(db),
    ).rejects.toThrow('append-only');
    await expect(
      sql`DELETE FROM inventory_ledger WHERE id=${first.ledger_id}`.execute(db),
    ).rejects.toThrow('append-only');
  });
});
