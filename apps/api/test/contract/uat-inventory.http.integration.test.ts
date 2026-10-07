import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import type { Database, JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  config,
  password,
  uatFixture,
  checkerTestDatabase,
} from '../../../../tools/bootstrap-uat-checker/test/fixtures.js';
import {
  bootstrapUatAuthority,
  F2A_UAT_PERMISSIONS,
} from '../../../../tools/bootstrap-uat-authority/src/bootstrap.js';
import { transferTransitQuery } from '../../src/modules/inventory/stock-transfer-evidence.js';
import { bootstrapOperations } from '../../../../tools/bootstrap-operations/src/bootstrap.js';
import { bootstrapInventoryUatConfig } from '../../../../tools/bootstrap-operations/src/inventory-uat-config.js';
import {
  setupUatApprovalPolicies,
  UAT_INVENTORY_ACTIONS,
} from '../../src/local-uat/approval-setup.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { OrganizationContextModule } from '../../src/modules/organization-context/organization-context.module.js';
import { ReferenceMasterModule } from '../../src/modules/reference-master/reference-master.module.js';
import { InventoryModule } from '../../src/modules/inventory/inventory.module.js';
import { ApprovalSubjectAdapterRegistry } from '../../src/modules/approvals/approval-subject-adapter.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';

// Runs in the disposable test database by default. UAT_POSTGRES_URL is an explicit
// native-test opt-in; this harness never targets a canonical SKU or local UAT tenant.
describe('F2-A closure / real Nest HTTP and independent checker', () => {
  let db: Database;
  let close: () => Promise<void>;
  let app: NestFastifyApplication;
  let f: Awaited<ReturnType<typeof uatFixture>>;
  let maker: string;
  let checker: string;
  let source: string, destination: string;
  let sourceLocation: string, destinationLocation: string, reason: string;
  let sku: string, skuUnit: string;

  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
    f = await uatFixture(db, true, process.env.RUN_UAT_BROWSER === 'true');
    await bootstrapUatAuthority(db, config, f.input, 'F2A');
    // Exercise the supported configuration boundary used by active local UAT.
    const operations = await bootstrapOperations(db, config, {
      companyCode: f.input.companyCode,
      actorUsername: f.input.administratorUsername,
      branchCode: 'INV',
      branchName: 'Inventory fixture',
      branchAddress: {},
      warehouseCode: 'SRC',
      warehouseName: 'Source fixture',
      warehouseAddress: {},
      stockLocationCode: 'SRC-STOCK',
      stockLocationName: 'Source stock',
    });
    const configured = await bootstrapInventoryUatConfig(db, config, {
      companyCode: f.input.companyCode,
      actorUsername: f.input.administratorUsername,
    });
    source = operations.warehouse_id;
    sourceLocation = operations.stock_location_id;
    destination = configured.destination_warehouse_id;
    destinationLocation = configured.destination_stock_location_id;
    reason = configured.reason_code_id;
    class Infrastructure {}
    Global()(Infrastructure);
    Module({
      providers: [
        { provide: DATABASE, useValue: db },
        {
          provide: SERVER_CONFIG,
          useValue: {
            ...config,
            allowedOrigins: [...config.allowedOrigins, `http://${f.hostname}:13000`],
          },
        },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infrastructure);
    class Application {}
    Module({
      imports: [
        Infrastructure,
        IdentityAccessModule,
        OrganizationContextModule,
        ReferenceMasterModule,
        InventoryModule,
      ],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(Application);
    app = await NestFactory.create<NestFastifyApplication>(
      Application,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.register(cookie);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    if (process.env.RUN_UAT_BROWSER === 'true') await app.listen(14000, '127.0.0.1');
    maker = await login(f.input.administratorUsername);
    checker = await login(f.input.checkerUsername);
    f.actor = await f.auth.validateAccessToken(maker, randomUUID());
    const category = await create('master/categories', { code: 'INV', name: 'Inventory fixture' });
    const unit = await create('master/units', {
      code: 'PCS',
      name: 'Piece',
      dimension: 'COUNT',
      decimal_scale: 4,
    });
    const product = await create('master/products', {
      code: 'INV',
      name: 'Inventory fixture',
      category_id: category.id,
    });
    const created = await create(`master/products/${product.id}/skus`, {
      sku: 'INV-UAT',
      base_unit_id: unit.id,
    });
    sku = created.id;
    skuUnit = (
      await sql<{
        id: string;
      }>`SELECT id FROM sku_units WHERE company_id=${f.actor.companyId} AND sku_id=${sku}`.execute(
        db,
      )
    ).rows[0]!.id;
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  async function login(username: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: {
        origin: 'https://ops.test',
        'sec-fetch-site': 'same-origin',
        'x-tbpsr-routed-host': f.hostname,
        'idempotency-key': randomUUID(),
      },
      payload: { username, password, client_type: 'OPERATIONS_WEB' },
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ data: { access_token: string } }>().data.access_token;
  }
  function headers(token = maker, key = randomUUID()) {
    return {
      authorization: `Bearer ${token}`,
      'x-company-id': f.actor.companyId,
      'idempotency-key': key,
    };
  }
  async function get<T>(path: string, token = maker): Promise<T> {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/${path}`,
      headers: headers(token),
    });
    expect(response.statusCode).toBe(200);
    return response.json<{ data: T }>().data;
  }
  async function create(path: string, payload: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/${path}`,
      headers: headers(),
      payload,
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ data: { id: string } }>().data;
  }
  type Document = {
    id: string;
    version_no: number;
    status: string;
    approval_request_id: string;
    lines: Array<{ id: string }>;
  };
  async function command(
    path: string,
    payload: Record<string, unknown>,
    token = maker,
    key = randomUUID(),
    method: 'POST' | 'PUT' = 'POST',
  ) {
    const response = await app.inject({
      method,
      url: `/api/v1/${path}`,
      headers: headers(token, key),
      payload,
    });
    const error = response.json<{ error?: { code: string; message: string } }>().error;
    expect(
      response.statusCode,
      `${path}: ${error?.code ?? ''} ${error?.message ?? ''}`,
    ).toBeLessThan(300);
    expect(response.statusCode).toBeGreaterThanOrEqual(200);
    return response.json<{ data: Document }>().data;
  }
  async function decide(id: string, action: 'APPROVE' | 'REJECT' | 'RETURN' = 'APPROVE') {
    const approval = await get<{ version_no: number }>(`approval-requests/${id}`, checker);
    return command(
      `approval-requests/${id}/actions`,
      { action, expected_version: approval.version_no, comment: 'Independent checker fixture' },
      checker,
    );
  }
  async function balance(location = sourceLocation) {
    const rows = await get<Array<{ on_hand: string; reserved: string; available: string }>>(
      `stock-balances?location_id=${location}&sku_id=${sku}&include_zero=true`,
    );
    return rows[0] ?? { on_hand: '0.0000', reserved: '0.0000', available: '0.0000' };
  }
  async function adjustment(quantity = '20.0000') {
    const created = await create('stock-adjustments', {
      warehouse_id: source,
      adjustment_type: 'CORRECTION',
      reason_code_id: reason,
      lines: [
        {
          sku_id: sku,
          sku_unit_id: skuUnit,
          stock_location_id: sourceLocation,
          quantity_delta: quantity,
        },
      ],
    });
    return get<Document>(`stock-adjustments/${created.id}`);
  }
  async function seedStock() {
    let doc = await adjustment();
    doc = await command(`stock-adjustments/${doc.id}/submit`, { expected_version: doc.version_no });
    await decide(doc.approval_request_id);
    doc = await get<Document>(`stock-adjustments/${doc.id}`);
    return command(`stock-adjustments/${doc.id}/post`, { expected_version: doc.version_no });
  }

  it('missing policy fails closed without proposal, balance or evidence activation', async () => {
    const doc = await adjustment();
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-adjustments/${doc.id}/submit`,
      headers: headers(),
      payload: { expected_version: doc.version_no },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: 'STATE_CONFLICT', message: 'No effective approval policy applies' },
    });
    expect((await get<Document>(`stock-adjustments/${doc.id}`)).status).toBe('DRAFT');
    expect((await balance()).on_hand).toBe('0.0000');
    expect(
      (
        await sql`SELECT id FROM approval_requests WHERE company_id=${f.actor.companyId}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });

  it('configures four exact policies, two custody locations and idempotent evidence without session revocation', async () => {
    const setup = () =>
      setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername, undefined, 'F2A');
    const first = await setup();
    expect(first.policy_ids).toHaveLength(4);
    expect(first.custody_location_ids).toHaveLength(2);
    const policies = (
      await sql<{
        action_code: string;
      }>`SELECT p.module,p.action_code,p.scope_type,p.scope_id,p.condition_json,p.effective_to,p.expires_after_minutes,s.step_no,s.min_approvals,s.allow_self_approval,r.code,r.system_role
      FROM approval_policies p JOIN approval_policy_steps s ON s.approval_policy_id=p.id AND s.company_id=p.company_id JOIN roles r ON r.id=s.approver_role_id AND r.company_id=s.company_id WHERE p.company_id=${f.actor.companyId} AND p.active=true AND s.active=true ORDER BY p.action_code`.execute(
        db,
      )
    ).rows;
    expect(policies).toHaveLength(4);
    expect(policies.map((p) => p.action_code)).toEqual([...UAT_INVENTORY_ACTIONS].sort());
    for (const policy of policies)
      expect(policy).toMatchObject({
        module: 'inventory',
        scope_type: 'COMPANY',
        scope_id: f.actor.companyId,
        condition_json: {},
        effective_to: null,
        expires_after_minutes: null,
        step_no: 1,
        min_approvals: 1,
        allow_self_approval: false,
        code: 'CONVERSION_CHECKER',
        system_role: false,
      });
    const footprint = async () =>
      (
        await sql`SELECT (SELECT count(*) FROM audit_logs WHERE company_id=${f.actor.companyId}) AS audits,(SELECT count(*) FROM outbox_events WHERE company_id=${f.actor.companyId}) AS events`.execute(
          db,
        )
      ).rows;
    const before = await footprint();
    expect(await setup()).toEqual({ ...first, replayed: true });
    expect(await footprint()).toEqual(before);
    expect((await f.auth.validateAccessToken(maker, randomUUID())).userId).toBe(f.actor.userId);
    const permissions = (
      await sql<{
        code: string;
      }>`SELECT p.code FROM role_permissions rp JOIN roles r ON r.id=rp.role_id AND r.company_id=rp.company_id JOIN permissions p ON p.id=rp.permission_id WHERE r.company_id=${f.actor.companyId} AND r.code='INVENTORY_OPERATOR' AND rp.effect='ALLOW'`.execute(
        db,
      )
    ).rows
      .map((p) => p.code)
      .sort();
    expect(permissions).toEqual([...F2A_UAT_PERMISSIONS].sort());
  });

  it('adjustment requires checker and a separate post; stale/replay/rollback behavior remains governed', async () => {
    const before = await balance();
    let doc = await adjustment();
    doc = await command(`stock-adjustments/${doc.id}/submit`, { expected_version: doc.version_no });
    expect(doc.status).toBe('PENDING_APPROVAL');
    expect(await balance()).toEqual(before);
    const request = await get<{ version_no: number }>(
      `approval-requests/${doc.approval_request_id}`,
      checker,
    );
    const self = await app.inject({
      method: 'POST',
      url: `/api/v1/approval-requests/${doc.approval_request_id}/actions`,
      headers: headers(),
      payload: { action: 'APPROVE', expected_version: request.version_no },
    });
    expect(self.statusCode).toBe(403);
    await decide(doc.approval_request_id);
    expect(await balance()).toEqual(before);
    doc = await get<Document>(`stock-adjustments/${doc.id}`);
    expect(doc.status).toBe('APPROVED');
    const key = randomUUID(),
      input = { expected_version: doc.version_no };
    const posted = await command(`stock-adjustments/${doc.id}/post`, input, maker, key);
    expect(posted.status).toBe('POSTED');
    expect(await command(`stock-adjustments/${doc.id}/post`, input, maker, key)).toEqual(posted);
    expect((await balance()).on_hand).toBe('20.0000');
    const stale = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-adjustments/${doc.id}/post`,
      headers: headers(),
      payload: input,
    });
    expect(stale.statusCode).toBe(409);
    const evidence = (
      await sql`SELECT (SELECT count(*) FROM inventory_ledger WHERE company_id=${f.actor.companyId} AND reference_id=${doc.id}) AS ledger,(SELECT count(*) FROM audit_logs WHERE company_id=${f.actor.companyId} AND entity_id=${doc.id} AND action='inventory.adjustment.posted') AS audit,(SELECT count(*) FROM outbox_events WHERE company_id=${f.actor.companyId} AND aggregate_id=${doc.id}) AS events`.execute(
        db,
      )
    ).rows[0];
    expect(Number(evidence?.ledger)).toBe(1);
    expect(Number(evidence?.audit)).toBe(1);
    expect(Number(evidence?.events)).toBeGreaterThan(0);
  });

  it.each(['REJECT', 'RETURN'] as const)(
    'non-approval %s has no stock effect and stays separate from document status',
    async (action) => {
      const before = await balance();
      let doc = await adjustment('1.0000');
      doc = await command(`stock-adjustments/${doc.id}/submit`, {
        expected_version: doc.version_no,
      });
      await decide(doc.approval_request_id, action);
      expect((await get<Document>(`stock-adjustments/${doc.id}`)).status).toBe('PENDING_APPROVAL');
      expect(await balance()).toEqual(before);
    },
  );

  it('opname freezes, counts, approves without stock effect, then posts an exact variance once', async () => {
    const before = await balance();
    const created = await create('stock-opnames', {
      warehouse_id: source,
      reason_code_id: reason,
      freeze_movement: true,
      lines: [{ sku_id: sku, stock_location_id: sourceLocation }],
    });
    let doc = await get<Document>(`stock-opnames/${created.id}`);
    const count = `${BigInt(before.on_hand.split('.')[0]!) + 1n}.0000`;
    doc = await command(
      `stock-opnames/${doc.id}/counts`,
      {
        expected_version: doc.version_no,
        lines: [{ line_id: doc.lines[0]!.id, counted_qty_base: count }],
      },
      maker,
      randomUUID(),
      'PUT',
    );
    doc = await command(`stock-opnames/${doc.id}/review`, { expected_version: doc.version_no });
    expect(doc.status).toBe('PENDING_APPROVAL');
    expect(await balance()).toEqual(before);
    await decide(doc.approval_request_id);
    doc = await get<Document>(`stock-opnames/${doc.id}`);
    expect(doc.status).toBe('APPROVED');
    const input = { expected_version: doc.version_no },
      key = randomUUID();
    expect((await command(`stock-opnames/${doc.id}/post`, input, maker, key)).status).toBe(
      'POSTED',
    );
    await command(`stock-opnames/${doc.id}/post`, input, maker, key);
    expect((await balance()).on_hand).toBe(count);
  });

  it('transfer approval reserves; partial dispatch/receipt and approved shortage reconcile atomically', async () => {
    await seedStock();
    const before = await balance();
    const created = await create('stock-transfers', {
      source_warehouse_id: source,
      destination_warehouse_id: destination,
      reason_code_id: reason,
      lines: [
        {
          sku_id: sku,
          sku_unit_id: skuUnit,
          source_stock_location_id: sourceLocation,
          destination_stock_location_id: destinationLocation,
          quantity: '4.0000',
        },
      ],
    });
    let doc = await get<Document>(`stock-transfers/${created.id}`);
    doc = await command(`stock-transfers/${doc.id}/request`, { expected_version: doc.version_no });
    expect(doc.status).toBe('REQUESTED');
    expect(await balance()).toEqual(before);
    await decide(doc.approval_request_id);
    doc = await get<Document>(`stock-transfers/${doc.id}`);
    expect(doc.status).toBe('APPROVED');
    expect((await balance()).reserved).toBe('4.0000');
    doc = await command(`stock-transfers/${doc.id}/dispatch`, {
      expected_version: doc.version_no,
      dispatch_id: randomUUID(),
      lines: [{ line_id: doc.lines[0]!.id, quantity_base: '2.0000' }],
    });
    expect(doc.status).toBe('SHIPPED');
    const premature = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-transfers/${doc.id}/receipts`,
      headers: headers(),
      payload: {
        expected_version: doc.version_no,
        receipt_id: randomUUID(),
        lines: [{ line_id: doc.lines[0]!.id, accepted_qty_base: '1.0000' }],
      },
    });
    expect(premature.statusCode).toBe(409);
    doc = await command(`stock-transfers/${doc.id}/dispatch`, {
      expected_version: doc.version_no,
      dispatch_id: randomUUID(),
      lines: [{ line_id: doc.lines[0]!.id, quantity_base: '2.0000' }],
    });
    expect(doc.status).toBe('IN_TRANSIT');
    const receiptKey = randomUUID(),
      receipt = {
        expected_version: doc.version_no,
        receipt_id: randomUUID(),
        lines: [
          {
            line_id: doc.lines[0]!.id,
            accepted_qty_base: '3.0000',
            shortage_qty_base: '1.0000',
            reason_code_id: reason,
          },
        ],
      };
    doc = await command(`stock-transfers/${doc.id}/receipts`, receipt, maker, receiptKey);
    expect(await command(`stock-transfers/${doc.id}/receipts`, receipt, maker, receiptKey)).toEqual(
      doc,
    );
    expect(doc.status).toBe('RECEIVED');
    expect((await balance(destinationLocation)).on_hand).toBe('3.0000');
    const differences = await get<
      Array<{
        id: string;
        status: string;
        version_no: number;
        category: string;
        approval_request_id: string;
      }>
    >(`stock-transfers/${doc.id}/discrepancies`);
    const difference = differences.find((item) => item.category === 'SHORT_RECEIPT')!;
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-transfers/${doc.id}/complete`,
      headers: headers(),
      payload: { expected_version: doc.version_no },
    });
    expect(blocked.statusCode).toBe(409);
    const proposed = await command(
      `stock-transfers/${doc.id}/discrepancies/${difference.id}/resolution-requests`,
      { expected_version: difference.version_no, resolution_code: 'CONFIRM_SHORTAGE' },
    );
    expect(proposed).toMatchObject({
      status: 'PENDING_APPROVAL',
      stock_transfer_item_id: doc.lines[0]!.id,
      reason_code_id: reason,
      quantity_base: '1.0000',
      version_no: difference.version_no + 1,
    });
    const transitBefore = (
      await sql<{
        balance: string;
      }>`SELECT qty_balance::text AS balance FROM stock_balances b JOIN stock_locations l ON l.id=b.stock_location_id AND l.company_id=b.company_id WHERE b.company_id=${f.actor.companyId} AND b.sku_id=${sku} AND l.location_type='IN_TRANSIT'`.execute(
        db,
      )
    ).rows[0]!.balance;
    expect(transitBefore).toBe('1.0000');
    await decide(proposed.approval_request_id);
    doc = await get<Document>(`stock-transfers/${doc.id}`);
    expect(
      (await command(`stock-transfers/${doc.id}/complete`, { expected_version: doc.version_no }))
        .status,
    ).toBe('COMPLETED');
    const reservations = await get<Array<{ status: string; quantity_remaining_base: string }>>(
      `stock-reservations?transfer_id=${doc.id}`,
    );
    expect(reservations).toEqual([
      expect.objectContaining({ status: 'CONSUMED', quantity_remaining_base: '0.0000' }),
    ]);
    const paired = (
      await sql`SELECT p.posting_type,sum(l.qty_delta_base)::text AS total FROM inventory_postings p JOIN inventory_ledger l ON l.inventory_posting_id=p.id AND l.company_id=p.company_id WHERE p.company_id=${f.actor.companyId} AND p.reference_id IN (SELECT id FROM transfer_dispatches WHERE stock_transfer_id=${doc.id} UNION SELECT id FROM transfer_receipts WHERE stock_transfer_id=${doc.id}) GROUP BY p.id`.execute(
        db,
      )
    ).rows;
    expect(paired.length).toBeGreaterThan(0);
    for (const pair of paired) expect(Number(pair.total)).toBe(0);
  });

  it('cannot settle a false shortage using another transfer custody for the same SKU', async () => {
    async function dispatched() {
      const created = await create('stock-transfers', {
        source_warehouse_id: source,
        destination_warehouse_id: destination,
        reason_code_id: reason,
        lines: [
          {
            sku_id: sku,
            sku_unit_id: skuUnit,
            source_stock_location_id: sourceLocation,
            destination_stock_location_id: destinationLocation,
            quantity: '2.0000',
          },
        ],
      });
      let doc = await get<Document>(`stock-transfers/${created.id}`);
      doc = await command(`stock-transfers/${doc.id}/request`, {
        expected_version: doc.version_no,
      });
      await decide(doc.approval_request_id);
      doc = await get<Document>(`stock-transfers/${doc.id}`);
      return command(`stock-transfers/${doc.id}/dispatch`, {
        expected_version: doc.version_no,
        dispatch_id: randomUUID(),
        lines: [{ line_id: doc.lines[0]!.id, quantity_base: '2.0000' }],
      });
    }
    let first = await dispatched();
    const second = await dispatched();
    first = await command(`stock-transfers/${first.id}/receipts`, {
      expected_version: first.version_no,
      receipt_id: randomUUID(),
      lines: [{ line_id: first.lines[0]!.id, accepted_qty_base: '2.0000' }],
    });
    const falseShortage = await command(`stock-transfers/${first.id}/discrepancies`, {
      expected_version: first.version_no,
      line_id: first.lines[0]!.id,
      category: 'SHORT_RECEIPT',
      quantity_base: '1.0000',
      reason_code_id: reason,
    });
    const proposed = await command(
      `stock-transfers/${first.id}/discrepancies/${falseShortage.id}/resolution-requests`,
      { expected_version: falseShortage.version_no, resolution_code: 'CONFIRM_SHORTAGE' },
    );
    const request = await get<{ version_no: number; status: string }>(
      `approval-requests/${proposed.approval_request_id}`,
      checker,
    );
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/approval-requests/${proposed.approval_request_id}/actions`,
      headers: headers(checker),
      payload: { action: 'APPROVE', expected_version: request.version_no },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'STATE_CONFLICT' } });
    expect(await get(`approval-requests/${proposed.approval_request_id}`, checker)).toMatchObject({
      status: 'PENDING',
      version_no: request.version_no,
    });
    expect(
      (
        await sql`SELECT id FROM transfer_discrepancy_resolutions WHERE company_id=${f.actor.companyId} AND transfer_discrepancy_id=${falseShortage.id}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
    expect((await get<Document>(`stock-transfers/${second.id}`)).status).toBe('IN_TRANSIT');
    expect(
      (
        await sql<{
          qty: string;
        }>`SELECT qty_balance::text AS qty FROM stock_balances b JOIN stock_locations l ON l.id=b.stock_location_id AND l.company_id=b.company_id WHERE b.company_id=${f.actor.companyId} AND b.sku_id=${sku} AND l.location_type='IN_TRANSIT'`.execute(
          db,
        )
      ).rows[0]?.qty,
    ).toBe('2.0000');
  });

  it.skipIf(!process.env.UAT_POSTGRES_URL)(
    'native PostgreSQL serializes shortage activation against a concurrent receipt',
    async () => {
      const created = await create('stock-transfers', {
        source_warehouse_id: source,
        destination_warehouse_id: destination,
        reason_code_id: reason,
        lines: [
          {
            sku_id: sku,
            sku_unit_id: skuUnit,
            source_stock_location_id: sourceLocation,
            destination_stock_location_id: destinationLocation,
            quantity: '2.0000',
          },
        ],
      });
      let doc = await get<Document>('stock-transfers/' + created.id);
      doc = await command('stock-transfers/' + doc.id + '/request', {
        expected_version: doc.version_no,
      });
      await decide(doc.approval_request_id);
      doc = await get<Document>('stock-transfers/' + doc.id);
      doc = await command('stock-transfers/' + doc.id + '/dispatch', {
        expected_version: doc.version_no,
        dispatch_id: randomUUID(),
        lines: [{ line_id: doc.lines[0]!.id, quantity_base: '2.0000' }],
      });
      const discrepancy = await command('stock-transfers/' + doc.id + '/discrepancies', {
        expected_version: doc.version_no,
        line_id: doc.lines[0]!.id,
        category: 'SHORT_RECEIPT',
        quantity_base: '1.0000',
        reason_code_id: reason,
      });
      const proposal = await command(
        'stock-transfers/' + doc.id + '/discrepancies/' + discrepancy.id + '/resolution-requests',
        { expected_version: discrepancy.version_no, resolution_code: 'CONFIRM_SHORTAGE' },
      );
      const approval = await get<{ version_no: number }>(
        'approval-requests/' + proposal.approval_request_id,
        checker,
      );
      const responses = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/approval-requests/' + proposal.approval_request_id + '/actions',
          headers: headers(checker),
          payload: { expected_version: approval.version_no, action: 'APPROVE' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/stock-transfers/' + doc.id + '/receipts',
          headers: headers(),
          payload: {
            expected_version: doc.version_no,
            receipt_id: randomUUID(),
            lines: [{ line_id: doc.lines[0]!.id, accepted_qty_base: '2.0000' }],
          },
        }),
      ]);
      expect(
        responses.filter((response) => response.statusCode >= 200 && response.statusCode < 300),
      ).toHaveLength(1);
      expect(responses.filter((response) => [409, 422].includes(response.statusCode))).toHaveLength(
        1,
      );
      const net = (await transferTransitQuery(f.actor.companyId, doc.id).execute(db)).rows;
      expect(net).toHaveLength(1);
      expect(['0.0000', '1.0000', '0', '1']).toContain(net[0]!.remaining);
      expect(
        (
          await sql`SELECT sku_id,stock_location_id FROM stock_balances WHERE company_id=${f.actor.companyId} AND qty_balance<0`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(0);
    },
  );

  it('receipt after approved shortage cannot consume another transfer custody', async () => {
    const dispatch = async () => {
      const created = await create('stock-transfers', {
        source_warehouse_id: source,
        destination_warehouse_id: destination,
        reason_code_id: reason,
        lines: [
          {
            sku_id: sku,
            sku_unit_id: skuUnit,
            source_stock_location_id: sourceLocation,
            destination_stock_location_id: destinationLocation,
            quantity: '2.0000',
          },
        ],
      });
      let doc = await get<Document>(`stock-transfers/${created.id}`);
      doc = await command(`stock-transfers/${doc.id}/request`, {
        expected_version: doc.version_no,
      });
      await decide(doc.approval_request_id);
      doc = await get<Document>(`stock-transfers/${doc.id}`);
      return command(`stock-transfers/${doc.id}/dispatch`, {
        expected_version: doc.version_no,
        dispatch_id: randomUUID(),
        lines: [{ line_id: doc.lines[0]!.id, quantity_base: '2.0000' }],
      });
    };
    const target = await dispatch(),
      unrelated = await dispatch();
    const discrepancy = await command(`stock-transfers/${target.id}/discrepancies`, {
      expected_version: target.version_no,
      line_id: target.lines[0]!.id,
      category: 'SHORT_RECEIPT',
      quantity_base: '1.0000',
      reason_code_id: reason,
    });
    const proposal = await command(
      `stock-transfers/${target.id}/discrepancies/${discrepancy.id}/resolution-requests`,
      {
        expected_version: discrepancy.version_no,
        resolution_code: 'CONFIRM_SHORTAGE',
      },
    );
    await decide(proposal.approval_request_id);
    const before = await get<Document>(`stock-transfers/${target.id}`);
    const location = (
      await sql<{
        id: string;
      }>`SELECT id FROM stock_locations WHERE company_id=${f.actor.companyId} AND location_type='IN_TRANSIT'`.execute(
        db,
      )
    ).rows[0]!.id;
    const stockBefore = await balance(location);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/stock-transfers/${target.id}/receipts`,
      headers: headers(),
      payload: {
        expected_version: before.version_no,
        receipt_id: randomUUID(),
        lines: [{ line_id: before.lines[0]!.id, accepted_qty_base: '2.0000' }],
      },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: 'STATE_CONFLICT' } });
    expect(await get(`stock-transfers/${target.id}`)).toEqual(before);
    expect(await balance(location)).toEqual(stockBefore);
    expect(
      (await transferTransitQuery(f.actor.companyId, target.id).execute(db)).rows[0]!.remaining,
    ).toBe('1.0000');
    expect(
      (await transferTransitQuery(f.actor.companyId, unrelated.id).execute(db)).rows[0]!.remaining,
    ).toBe('2.0000');
    expect(
      (
        await sql`SELECT id FROM transfer_receipts WHERE company_id=${f.actor.companyId} AND stock_transfer_id=${target.id}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });

  it.each(UAT_INVENTORY_ACTIONS)(
    'does not match unsupported approval conditions for %s',
    async (action) => {
      const request = (
        await sql<{
          subject_type: string;
          subject_id: string;
          proposed_payload_json: JsonValue;
        }>`SELECT subject_type,subject_id,proposed_payload_json FROM approval_requests WHERE company_id=${f.actor.companyId} AND action_code=${action} ORDER BY requested_at DESC LIMIT 1`.execute(
          db,
        )
      ).rows[0]!;
      await db.transaction().execute(async (trx) => {
        const adapter = app
          .get(ApprovalSubjectAdapterRegistry)
          .resolve(request.subject_type, action);
        const subject = (await adapter.readSubject(trx, {
          actor: f.actor,
          subjectId: request.subject_id,
          actionCode: action,
        }))!;
        const context = {
          transaction: trx,
          actor: f.actor,
          subject,
          subjectId: request.subject_id,
          actionCode: action,
        };
        expect(
          await adapter.matchesPolicyCondition(context, request.proposed_payload_json, {}),
        ).toBe(true);
        expect(
          await adapter.matchesPolicyCondition(context, request.proposed_payload_json, {
            unknown_threshold: '999',
          }),
        ).toBe(false);
      });
    },
  );

  it('rolls back posting, document, ledger and balance when the transactional outbox fails', async () => {
    let doc = await adjustment('1.0000');
    doc = await command(`stock-adjustments/${doc.id}/submit`, { expected_version: doc.version_no });
    await decide(doc.approval_request_id);
    doc = await get<Document>(`stock-adjustments/${doc.id}`);
    const before = await balance();
    const outbox = vi
      .spyOn(app.get(OutboxService), 'append')
      .mockRejectedValue(new Error('fixture failure'));
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/stock-adjustments/${doc.id}/post`,
        headers: headers(),
        payload: { expected_version: doc.version_no },
      });
      expect(response.statusCode).toBe(500);
    } finally {
      outbox.mockRestore();
    }
    expect(await balance()).toEqual(before);
    expect((await get<Document>(`stock-adjustments/${doc.id}`)).status).toBe('APPROVED');
    expect(
      (
        await sql`SELECT id FROM inventory_ledger WHERE company_id=${f.actor.companyId} AND reference_id=${doc.id}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });

  it.skipIf(process.env.RUN_UAT_BROWSER !== 'true')(
    'real Operations browser reads inventory and submits, independently approves and posts an adjustment',
    async () => {
      const browser = await chromium.launch({
        headless: true,
        args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'],
      });
      try {
        const makerPage = await (await browser.newContext()).newPage();
        const checkerPage = await (await browser.newContext()).newPage();
        const base = `http://${f.hostname}:13000`;
        const loginBrowser = async (page: Page, username: string) => {
          await page.goto(`${base}/login`);
          await page.getByLabel('Username').fill(username);
          await page.getByLabel('Kata sandi').fill(password);
          const loginResponse = page.waitForResponse(
            (item) =>
              item.url().endsWith('/api/v1/auth/login') && item.request().method() === 'POST',
          );
          await page.getByRole('button', { name: 'Masuk', exact: true }).click();
          expect((await loginResponse).status()).toBe(200);
          await browserExpect(page).toHaveURL(/\/select-context$/, { timeout: 30000 });
        };
        await loginBrowser(makerPage, f.input.administratorUsername);
        await loginBrowser(checkerPage, f.input.checkerUsername);
        for (const [path, endpoint] of [
          ['inventory', 'inventory-summary'],
          ['inventory/stock', 'stock-balances'],
          ['inventory/ledger', 'inventory-ledger'],
          ['inventory/reservations', 'stock-reservations'],
        ] as const) {
          const response = makerPage.waitForResponse(
            (item) =>
              item.url().includes(`/api/v1/${endpoint}`) && item.request().method() === 'GET',
          );
          await makerPage.goto(`${base}/${path}`);
          expect((await response).status()).toBe(200);
          await browserExpect(makerPage.getByRole('heading', { level: 1 })).toBeVisible();
        }
        const before = await balance();
        const doc = await adjustment('1.0000');
        makerPage.on('dialog', (dialog) => dialog.accept());
        await makerPage.goto(`${base}/inventory/adjustments/${doc.id}`);
        await makerPage
          .getByRole('button', { name: 'Ajukan untuk persetujuan', exact: true })
          .click();
        await browserExpect(
          makerPage.getByText('Dokumen berhasil diajukan untuk persetujuan.'),
        ).toBeVisible();
        const pending = await get<Document>(`stock-adjustments/${doc.id}`);
        expect(pending.status).toBe('PENDING_APPROVAL');
        expect(await balance()).toEqual(before);
        await checkerPage.goto(`${base}/approvals/${pending.approval_request_id}`);
        await checkerPage.getByRole('button', { name: 'Setujui', exact: true }).click();
        const approvalResponse = checkerPage.waitForResponse(
          (item) =>
            item.url().endsWith(`/approval-requests/${pending.approval_request_id}/actions`) &&
            item.request().method() === 'POST',
        );
        await checkerPage.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
        expect((await approvalResponse).status()).toBe(201);
        expect((await get<Document>(`stock-adjustments/${doc.id}`)).status).toBe('APPROVED');
        expect(await balance()).toEqual(before);
        await makerPage.reload();
        await makerPage.getByRole('button', { name: 'Posting stok', exact: true }).click();
        await browserExpect(
          makerPage.getByText('Penyesuaian berhasil diposting ke ledger stok.'),
        ).toBeVisible();
        expect((await get<Document>(`stock-adjustments/${doc.id}`)).status).toBe('POSTED');
        expect((await balance()).on_hand).toBe(
          `${BigInt(before.on_hand.split('.')[0]!) + 1n}.0000`,
        );
      } finally {
        await browser.close();
      }
    },
    120000,
  );

  it.each(
    UAT_INVENTORY_ACTIONS.flatMap((action) =>
      (['REJECT', 'RETURN'] as const).map((decision) => ({ action, decision })),
    ),
  )(
    '$action / $decision preserves stock and denies maker, stale decision and duplicate request',
    async ({ action, decision }) => {
      let doc: Document;
      let submitPath: string;
      let submitBody: Record<string, unknown>;
      if (action === 'inventory.adjustment.post') {
        doc = await adjustment('1.0000');
        submitPath = `stock-adjustments/${doc.id}/submit`;
        submitBody = { expected_version: doc.version_no };
      } else if (action === 'inventory.opname.post') {
        const created = await create('stock-opnames', {
          warehouse_id: source,
          reason_code_id: reason,
          freeze_movement: false,
          lines: [{ sku_id: sku, stock_location_id: sourceLocation }],
        });
        doc = await get<Document>(`stock-opnames/${created.id}`);
        doc = await command(
          `stock-opnames/${doc.id}/counts`,
          {
            expected_version: doc.version_no,
            lines: [{ line_id: doc.lines[0]!.id, counted_qty_base: (await balance()).on_hand }],
          },
          maker,
          randomUUID(),
          'PUT',
        );
        submitPath = `stock-opnames/${doc.id}/review`;
        submitBody = { expected_version: doc.version_no };
      } else {
        const created = await create('stock-transfers', {
          source_warehouse_id: source,
          destination_warehouse_id: destination,
          reason_code_id: reason,
          lines: [
            {
              sku_id: sku,
              sku_unit_id: skuUnit,
              source_stock_location_id: sourceLocation,
              destination_stock_location_id: destinationLocation,
              quantity: '1.0000',
            },
          ],
        });
        doc = await get<Document>(`stock-transfers/${created.id}`);
        submitPath = `stock-transfers/${doc.id}/request`;
        submitBody = { expected_version: doc.version_no };
        if (action === 'inventory.transfer.discrepancy.resolve') {
          doc = await command(submitPath, submitBody);
          await decide(doc.approval_request_id);
          doc = await get<Document>(`stock-transfers/${doc.id}`);
          doc = await command(`stock-transfers/${doc.id}/dispatch`, {
            expected_version: doc.version_no,
            dispatch_id: randomUUID(),
            lines: [{ line_id: doc.lines[0]!.id, quantity_base: '1.0000' }],
          });
          const discrepancy = await command(`stock-transfers/${doc.id}/discrepancies`, {
            expected_version: doc.version_no,
            line_id: doc.lines[0]!.id,
            category: 'SHORT_RECEIPT',
            quantity_base: '1.0000',
            reason_code_id: reason,
          });
          submitPath = `stock-transfers/${doc.id}/discrepancies/${discrepancy.id}/resolution-requests`;
          submitBody = {
            expected_version: discrepancy.version_no,
            resolution_code: 'CONFIRM_SHORTAGE',
          };
        }
      }
      const stockEvidence = async () =>
        (
          await sql`SELECT sku_id,stock_location_id,qty_balance::text,reserved_qty::text,version_no FROM stock_balances WHERE company_id=${f.actor.companyId} ORDER BY sku_id,stock_location_id`.execute(
            db,
          )
        ).rows;
      const before = await stockEvidence();
      const pending = await command(submitPath, submitBody);
      const request = await get<{ id: string; status: string; version_no: number }>(
        `approval-requests/${pending.approval_request_id}`,
        checker,
      );
      expect(request.status).toBe('PENDING');
      expect(await stockEvidence()).toEqual(before);
      const duplicate = await app.inject({
        method: 'POST',
        url: `/api/v1/${submitPath}`,
        headers: headers(),
        payload: submitBody,
      });
      expect(duplicate.statusCode).toBe(409);
      const self = await app.inject({
        method: 'POST',
        url: `/api/v1/approval-requests/${request.id}/actions`,
        headers: headers(),
        payload: { action: 'APPROVE', expected_version: request.version_no },
      });
      expect(self.statusCode).toBe(403);
      const stale = await app.inject({
        method: 'POST',
        url: `/api/v1/approval-requests/${request.id}/actions`,
        headers: headers(checker),
        payload: {
          action: decision,
          expected_version: request.version_no + 1,
          comment: 'Required independent checker decision',
        },
      });
      expect(stale.statusCode).toBe(409);
      await decide(request.id, decision);
      expect(
        (await get<{ status: string }>(`approval-requests/${request.id}`, checker)).status,
      ).toBe(decision === 'REJECT' ? 'REJECTED' : 'RETURNED');
      expect(await stockEvidence()).toEqual(before);
      expect(
        (
          await sql`SELECT id FROM approval_actions WHERE company_id=${f.actor.companyId} AND approval_request_id=${request.id}`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(1);
      expect(
        (
          await sql`SELECT id FROM outbox_events WHERE company_id=${f.actor.companyId} AND aggregate_id=${request.id} AND event_type='approval.action.recorded'`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(1);
      expect(
        (
          await sql`SELECT id FROM audit_logs WHERE company_id=${f.actor.companyId} AND entity_id=${request.id} AND action LIKE 'approval.action.%'`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(1);
    },
  );

  it('checker destination DENY prevents transfer approval and reservation without weakening COMPANY policy', async () => {
    const created = await create('stock-transfers', {
      source_warehouse_id: source,
      destination_warehouse_id: destination,
      reason_code_id: reason,
      lines: [
        {
          sku_id: sku,
          sku_unit_id: skuUnit,
          source_stock_location_id: sourceLocation,
          destination_stock_location_id: destinationLocation,
          quantity: '1.0000',
        },
      ],
    });
    let doc = await get<Document>('stock-transfers/' + created.id);
    doc = await command('stock-transfers/' + doc.id + '/request', {
      expected_version: doc.version_no,
    });
    const approval = await get<{ version_no: number }>(
      'approval-requests/' + doc.approval_request_id,
      checker,
    );
    const checkerActor = await f.auth.validateAccessToken(checker, randomUUID());
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES (${f.actor.companyId},${checkerActor.userId},'WAREHOUSE',${destination},'DENY',${f.actor.userId})`.execute(
      db,
    );
    const before = await balance();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/approval-requests/' + doc.approval_request_id + '/actions',
        headers: headers(checker),
        payload: { action: 'APPROVE', expected_version: approval.version_no },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ error: { code: 'RESOURCE_NOT_FOUND' } });
      expect((await get<Document>('stock-transfers/' + doc.id)).status).toBe('REQUESTED');
      expect(await balance()).toEqual(before);
      expect(
        (
          await sql`SELECT id FROM stock_reservations WHERE company_id=${f.actor.companyId} AND stock_transfer_id=${doc.id}`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await sql`SELECT id FROM approval_actions WHERE company_id=${f.actor.companyId} AND approval_request_id=${doc.approval_request_id}`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      // Deliberate authorization-drift fixture cleanup, never operational repair SQL.
      await sql`DELETE FROM user_scopes WHERE company_id=${f.actor.companyId} AND user_id=${checkerActor.userId} AND scope_type='WAREHOUSE' AND scope_id=${destination} AND effect='DENY'`.execute(
        db,
      );
    }
  });

  it('reservation permission, scoped filters, DENY and malformed cursor remain fail closed', async () => {
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/stock-reservations',
      headers: headers(checker),
    });
    expect(denied.statusCode).toBe(403);
    expect(await get(`stock-reservations?warehouse_id=${randomUUID()}`)).toEqual([]);
    const invalid = await app.inject({
      method: 'GET',
      url: '/api/v1/stock-reservations?cursor=invalid',
      headers: headers(),
    });
    expect(invalid.statusCode).toBe(422);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES (${f.actor.companyId},${f.actor.userId},'WAREHOUSE',${source},'DENY',${f.actor.userId})`.execute(
      db,
    );
    expect(await get('stock-reservations')).toEqual([]);
  });
});
