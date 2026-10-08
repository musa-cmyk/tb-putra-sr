import 'reflect-metadata';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { loadApiConfig } from '@tbpsr/config';
import { signAccessToken } from '@tbpsr/security';
import { createTestDatabase } from '@tbpsr/testing';
import { createDatabase, createPool } from '@tbpsr/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { PurchasingModule } from '../../src/modules/purchasing/purchasing.module.js';
import {
  GoodsReceiptController,
  PurchaseOrderController,
  SupplierController,
  SupplierInvoiceController,
  SupplierContactController,
  SkuReceiptPolicyController,
} from '../../src/modules/purchasing/purchasing.controller.js';
import { purchasingFixture, type PurchasingFixture } from '../helpers/purchasing-native.fixture.js';
import type { PurchasingRecord } from '../../src/modules/purchasing/purchasing-kernel.service.js';

describe('F4 HTTP real Nest DI, authentication, company and permissions', () => {
  let app: NestFastifyApplication,
    close: () => Promise<void>,
    f: PurchasingFixture,
    token: string,
    checkerToken: string;
  beforeAll(async () => {
    const test = process.env.UAT_POSTGRES_URL
      ? (() => {
          const pool = createPool(process.env.UAT_POSTGRES_URL);
          const database = createDatabase(pool);
          return { database, pool, close: () => database.destroy() };
        })()
      : await createTestDatabase();
    close = test.close;
    f = await purchasingFixture(
      'pool' in test
        ? test.pool
        : {
            query: (query, values) => test.pglite.query<Record<string, unknown>>(query, values),
            connect: () =>
              Promise.resolve({
                query: (query, values) => test.pglite.query(query, values),
                release: () => {},
              }),
          },
      test.database,
    );
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const config = loadApiConfig({
      NODE_ENV: 'test',
      APP_ENV: 'test',
      DATABASE_URL: 'postgresql://test:test@localhost/test',
      API_ALLOWED_ORIGINS: 'https://ops.test',
      TRUSTED_PROXY_CIDRS: '127.0.0.1/32',
      JWT_ISSUER: 'https://api.test',
      JWT_AUDIENCE: 'tbpsr-test',
      JWT_PRIVATE_KEY_PEM: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      JWT_PUBLIC_KEY_PEM: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      TOKEN_HMAC_KEY_ID: 'test',
      TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
      ENCRYPTION_KEY_ID: 'test',
      ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
      PASSWORD_PEPPER_ID: 'test',
      PASSWORD_PEPPER: 'test-fixture-not-a-local-credential',
    });
    class Infrastructure {}
    Global()(Infrastructure);
    Module({
      providers: [
        { provide: DATABASE, useValue: test.database },
        { provide: SERVER_CONFIG, useValue: config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infrastructure);
    class Application {}
    Module({
      imports: [Infrastructure, IdentityAccessModule, PurchasingModule],
      providers: [
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
        { provide: APP_GUARD, useExisting: AuthorizationGuard },
      ],
    })(Application);
    for (const [name, actor] of [
      ['maker', f.maker],
      ['checker', f.checker],
    ] as const) {
      const signed = signAccessToken(
        {
          iss: config.jwt.issuer,
          aud: config.jwt.audience,
          sub: actor.userId,
          company_id: f.company,
          session_id: actor.sessionId,
          security_epoch: 1,
        },
        config.jwt.privateKeyPem,
        config.jwt.accessTtlSeconds,
      ).token;
      if (name === 'maker') token = signed;
      else checkerToken = signed;
    }
    app = await NestFactory.create<NestFastifyApplication>(
      Application,
      new FastifyAdapter({ genReqId: () => randomUUID() }),
      { logger: false, abortOnError: false },
    );
    app.setGlobalPrefix('api/v1');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });
  const headers = (checker = false) => ({
    authorization: `Bearer ${checker ? checkerToken : token}`,
    'x-company-id': f.company,
    'idempotency-key': randomUUID(),
  });
  it.each([
    SupplierController,
    SupplierContactController,
    SkuReceiptPolicyController,
    PurchaseOrderController,
    GoodsReceiptController,
    SupplierInvoiceController,
  ])('resolves %s through real Nest module', (controller) => {
    expect(app.get(controller)).toBeInstanceOf(controller);
  });
  it.each([
    '/api/v1/master/suppliers',
    '/api/v1/purchase-orders',
    '/api/v1/goods-receipts',
    '/api/v1/supplier-invoices',
  ])('guards anonymous %s', async (url) => {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });
  it('read list preserves envelope and correct global API prefix', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/master/suppliers',
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<Record<string, unknown>>()).toMatchObject({
      data: { items: [{ id: f.supplier }], next_cursor: null },
    });
  });
  it('rejects wrong company and independently scoped checker without business permission', async () => {
    const wrong = await app.inject({
      method: 'GET',
      url: '/api/v1/purchase-orders',
      headers: { ...headers(), 'x-company-id': randomUUID() },
    });
    expect(wrong.statusCode).toBe(403);
    const checker = await app.inject({
      method: 'POST',
      url: '/api/v1/goods-receipts',
      headers: headers(true),
      payload: {},
    });
    expect(checker.statusCode).toBe(403);
  });
  it('validates exact reversal body rather than permitting arbitrary lineage overrides', async () => {
    const po = await f.order(),
      gr = await f.receive(po, ['10']);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/goods-receipts/${gr.id as string}/reverse`,
      headers: headers(),
      payload: {
        ...f.reversalInput(gr, ['2']),
        expected_version: gr.version_no,
        sku_id: randomUUID(),
      },
    });
    expect(response.statusCode).toBe(422);
  });
  it('HTTP partial reversal creates PENDING approval and no physical effect until independent APPROVE', async () => {
    const po = await f.order(),
      gr = await f.receive(po, ['10']);
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/goods-receipts/${gr.id as string}/reverse`,
      headers: headers(),
      payload: { ...f.reversalInput(gr, ['2']), expected_version: gr.version_no },
    });
    expect(response.statusCode).toBe(201);
    const data = response.json<{ data: { approval: { id: string; status: string } } }>().data;
    expect(data.approval.status).toBe('PENDING');
    expect(await f.effect(gr)).toBe('10.0000');
    const approved = await app.inject({
      method: 'POST',
      url: `/api/v1/approval-requests/${data.approval.id}/actions`,
      headers: headers(true),
      payload: { action: 'APPROVE', expected_version: 1 },
    });
    expect(approved.statusCode).toBe(201);
    expect(await f.effect(gr)).toBe('8.0000');
  });
  it('stale OCC and missing idempotency fail without creating reversal evidence', async () => {
    const po = await f.order(),
      gr = await f.receive(po, ['10']);
    const stale = await app.inject({
      method: 'POST',
      url: `/api/v1/goods-receipts/${gr.id as string}/reverse`,
      headers: headers(),
      payload: { ...f.reversalInput(gr, ['1']), expected_version: 1 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<Record<string, unknown>>()).toMatchObject({
      error: { code: 'VERSION_CONFLICT' },
    });
    const missing = headers();
    delete (missing as Partial<typeof missing>)['idempotency-key'];
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/goods-receipts/${gr.id as string}/reverse`,
          headers: missing,
          payload: { ...f.reversalInput(gr, ['1']), expected_version: gr.version_no },
        })
      ).statusCode,
    ).toBe(422);
  });
  it('Supplier tax identifier is encrypted, masked in every envelope, and preserved on omitted PATCH', async () => {
    const input = {
      supplier_no: 'HTTP-F4',
      name: 'Supplier HTTP F4',
      phone: null,
      email: null,
      tax_number: 'SYNTHETIC-F4-IDENTIFIER',
      address_json: { address: 'Test' },
      default_payment_term_days: 7,
    };
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/master/suppliers',
      headers: headers(),
      payload: input,
    });
    expect(create.statusCode).toBe(201);
    expect(create.headers.etag).toBe('"v1"');
    const supplier = create.json<{ data: { id: string; tax_number: string } }>().data;
    expect(supplier.tax_number).toBe('MASKED');
    expect(create.body).not.toContain(input.tax_number);
    const before = await f.q(
      'SELECT tax_number,tax_number_ciphertext,tax_number_key_id FROM suppliers WHERE id=$1',
      [supplier.id],
    );
    expect(before.rows[0]!.tax_number).toBeNull();
    expect(before.rows[0]!.tax_number_ciphertext).not.toBeNull();
    const update: Partial<typeof input> = { ...input };
    delete update.tax_number;
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master/suppliers/${supplier.id}`,
      headers: headers(),
      payload: { ...update, name: 'Revised', expected_version: 1 },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.headers.etag).toBe('"v2"');
    expect(
      (await f.q('SELECT tax_number_ciphertext FROM suppliers WHERE id=$1', [supplier.id])).rows[0]!
        .tax_number_ciphertext,
    ).toEqual(before.rows[0]!.tax_number_ciphertext);
    const evidence = await f.q(
      'SELECT to_jsonb(a)::text AS evidence FROM audit_logs a WHERE company_id=$1 AND entity_id=$2',
      [f.company, supplier.id],
    );
    expect(JSON.stringify(evidence.rows)).not.toContain(input.tax_number);
    const idem = await f.q(
      'SELECT response_json::text AS response FROM idempotency_keys WHERE company_id=$1 AND scope=$2',
      [f.company, 'F4.supplier.save'],
    );
    expect(idem.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(idem.rows)).not.toContain(input.tax_number);
  });
  it('Supplier contacts enforce one active primary and retain deactivated history', async () => {
    const payload = {
      name: 'Primary F4',
      role_title: null,
      phone: null,
      email: null,
      is_primary: true,
    };
    const first = await app.inject({
      method: 'POST',
      url: `/api/v1/master/suppliers/${f.supplier}/contacts`,
      headers: headers(),
      payload,
    });
    expect(first.statusCode).toBe(201);
    const contact = first.json<{ data: { id: string } }>().data;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/master/suppliers/${f.supplier}/contacts`,
          headers: headers(),
          payload: { ...payload, name: 'Conflicting primary' },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/master/suppliers/${f.supplier}/contacts/${contact.id}/deactivate`,
          headers: headers(),
          payload: { expected_version: 1 },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await f.q('SELECT active FROM supplier_contacts WHERE id=$1', [contact.id])).rows[0]!.active,
    ).toBe(false);
  });
  it('explicit policy API has real RBAC, OCC, overlap and immutable posting evidence', async () => {
    await f.q(
      "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code LIKE 'master.sku_receipt_policy.%'",
      [f.company, f.makerRole, f.maker.userId],
    );
    const po = await f.order(),
      sku = (po.lines as Array<Record<string, unknown>>)[0]!.sku_id;
    const url = `/api/v1/master/skus/${sku as string}/receipt-policies`;
    expect((await app.inject({ method: 'GET', url, headers: headers(true) })).statusCode).toBe(403);
    const current = await app.inject({ method: 'GET', url, headers: headers() });
    expect(current.statusCode).toBe(200);
    const policy = current.json<{ data: { items: Array<{ id: string; version_no: number }> } }>()
      .data.items[0]!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: headers(),
          payload: { effective_from: '2020-01-01T00:00:00Z', effective_to: null },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: headers(),
          payload: {
            batch_required: false,
            expiry_required: false,
            effective_from: '2020-01-01T00:00:00Z',
            effective_to: null,
          },
        })
      ).statusCode,
    ).toBe(409);
    const body = {
      batch_required: true,
      expiry_required: false,
      effective_from: '2020-01-01T00:00:00Z',
      effective_to: null,
      expected_version: policy.version_no,
    };
    const updated = await app.inject({
      method: 'PATCH',
      url: `${url}/${policy.id}`,
      headers: headers(),
      payload: body,
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.headers.etag).toBe('"v2"');
    const gr = await f.receipts.create(f.maker, randomUUID(), f.receiptInput(po, ['10']));
    const blocked = await app.inject({
      method: 'POST',
      url: `/api/v1/goods-receipts/${gr.id as string}/post`,
      headers: headers(),
      payload: { expected_version: 1 },
    });
    expect(blocked.statusCode).toBe(422);
    expect(
      blocked
        .json<{ error: { field_errors: Array<{ field: string }> } }>()
        .error.field_errors.some((field) => field.field === 'batch_no'),
    ).toBe(true);
  });
  it('standalone/nested contact reads use the same canonical owner and mutations', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/master/supplier-contacts',
      headers: headers(),
      payload: {
        supplier_id: f.supplier,
        name: 'Standalone',
        role_title: null,
        phone: null,
        email: null,
        is_primary: false,
      },
    });
    expect(created.statusCode).toBe(201);
    const contact = created.json<{ data: { id: string } }>().data;
    for (const url of [
      '/api/v1/master/supplier-contacts',
      `/api/v1/master/suppliers/${f.supplier}/contacts`,
      `/api/v1/master/supplier-contacts/${contact.id}`,
    ])
      expect((await app.inject({ method: 'GET', url, headers: headers() })).statusCode).toBe(200);
  });
  it('historical PUR-07 delegates F0-B with both OCC versions and identical replay', async () => {
    await f.q(
      "INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT $1,$2,id,'ALLOW',$3 FROM permissions WHERE code='purchase.order.approve'",
      [f.company, f.checkerRole, f.maker.userId],
    );
    const po = await f.draftOrder(),
      submitted = await f.orders.submit(f.maker, po.id as string, randomUUID(), 1),
      url = `/api/v1/purchase-orders/${po.id as string}/approve`,
      requestHeaders = headers(true),
      payload = { expected_version: submitted.version_no, approval_expected_version: 1 };
    const first = await app.inject({ method: 'POST', url, headers: requestHeaders, payload });
    expect(first.statusCode).toBe(201);
    expect(first.json<Record<string, unknown>>()).toMatchObject({
      data: { approval: { status: 'APPROVED' }, subject: { status: 'APPROVED' } },
    });
    const replay = await app.inject({ method: 'POST', url, headers: requestHeaders, payload });
    expect(replay.statusCode).toBe(201);
    expect(replay.json<{ data: unknown }>().data).toEqual(first.json<{ data: unknown }>().data);
  });
  it('real HTTP Supplier to PO to independent approval to GR to invoice reconciles exact-once stock', async () => {
    const command = async (url: string, payload: Record<string, unknown>, checker = false) => {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: headers(checker),
        payload,
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ data: PurchasingRecord }>().data;
    };
    const read = async (url: string) => {
      const response = await app.inject({ method: 'GET', url, headers: headers() });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ data: PurchasingRecord }>().data;
    };
    const supplier = await command('/api/v1/master/suppliers', {
      supplier_no: randomUUID(),
      name: 'HTTP journey supplier',
      phone: null,
      email: null,
      tax_number: null,
      address_json: { address: 'Isolated verification' },
      default_payment_term_days: 0,
    });
    const template = await f.draftOrder();
    const po = await command('/api/v1/purchase-orders', {
      warehouse_id: f.warehouse,
      supplier_id: supplier.id,
      order_date: '2026-10-08',
      expected_date: null,
      currency_code: 'IDR',
      payment_term_days: 0,
      notes: null,
      lines: (template.lines as PurchasingRecord[]).map((item) => ({
        sku_id: item.sku_id,
        sku_unit_id: item.sku_unit_id,
        qty: '10',
        unit_price: '10',
        discount_amount: '0',
        tax_amount: '0',
      })),
    });
    const submitted = await command(`/api/v1/purchase-orders/${po.id as string}/submit`, {
      expected_version: 1,
    });
    const request = (submitted.approval as PurchasingRecord).id as string;
    expect((submitted.approval as PurchasingRecord).status).toBe('PENDING');
    const makerDecision = await app.inject({
      method: 'POST',
      url: `/api/v1/approval-requests/${request}/actions`,
      headers: headers(),
      payload: { action: 'APPROVE', expected_version: 1 },
    });
    expect(makerDecision.statusCode).toBe(403);
    await command(
      `/api/v1/approval-requests/${request}/actions`,
      { action: 'APPROVE', expected_version: 1 },
      true,
    );
    const approved = await read(`/api/v1/purchase-orders/${po.id as string}`);
    expect(approved.status).toBe('APPROVED');
    const gr = await command('/api/v1/goods-receipts', {
      ...f.receiptInput(approved, ['10']),
      supplier_id: supplier.id,
    });
    const postHeaders = headers(),
      postPayload = { expected_version: 1 },
      url = `/api/v1/goods-receipts/${gr.id as string}/post`;
    const posted = await app.inject({
      method: 'POST',
      url,
      headers: postHeaders,
      payload: postPayload,
    });
    expect(posted.statusCode, posted.body).toBe(200);
    const replay = await app.inject({
      method: 'POST',
      url,
      headers: postHeaders,
      payload: postPayload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json<{ data: unknown }>().data).toEqual(posted.json<{ data: unknown }>().data);
    const receipt = await read(`/api/v1/goods-receipts/${gr.id as string}`);
    expect(await f.effect(receipt)).toBe('10.0000');
    expect((await read(`/api/v1/purchase-orders/${po.id as string}`)).status).toBe('RECEIVED');
    const invoice = await command('/api/v1/supplier-invoices', {
      supplier_id: supplier.id,
      purchase_order_id: po.id,
      branch_id: f.branch,
      supplier_invoice_no: randomUUID(),
      invoice_date: '2026-10-08',
      due_date: '2026-10-08',
      lines: [
        {
          goods_receipt_item_id: (receipt.lines as PurchasingRecord[])[0]!.id,
          qty_base: '10',
          unit_price: '10',
          tax_amount: '0',
          description: 'HTTP commercial match',
        },
      ],
    });
    expect(invoice).toMatchObject({ version_no: 1, match_status: 'MATCHED', status: 'DRAFT' });
    expect((await read(`/api/v1/supplier-invoices/${invoice.id as string}`)).match_status).toBe(
      'MATCHED',
    );
    expect(
      (
        await f.q(
          "SELECT count(*)::int AS n FROM outbox_events WHERE company_id=$1 AND aggregate_id=$2 AND event_type='purchase.goods_receipt.posted'",
          [f.company, gr.id],
        )
      ).rows[0]!.n,
    ).toBe(1);
    expect(
      (
        await f.q(
          'SELECT count(*)::int AS n FROM audit_logs WHERE company_id=$1 AND entity_id=$2',
          [f.company, gr.id],
        )
      ).rows[0]!.n,
    ).toBeGreaterThan(0);
  });
});
