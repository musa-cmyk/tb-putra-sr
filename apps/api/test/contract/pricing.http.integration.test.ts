import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricingFixture, pricingPostgres } from '../helpers/pricing.fixture.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PricingModule } from '../../src/modules/pricing/pricing.module.js';
import { PricingController } from '../../src/modules/pricing/pricing.controller.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('Pricing native HTTP canonical guards and Nest DI', () => {
  let test: Awaited<ReturnType<typeof pricingPostgres>>,
    f: Awaited<ReturnType<typeof pricingFixture>>,
    app: NestFastifyApplication;
  beforeAll(async () => {
    test = await pricingPostgres();
    f = await pricingFixture(test.database);
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: test.database },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({
      imports: [Infra, IdentityAccessModule, PricingModule],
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
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await test?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
    'idempotency-key': randomUUID(),
  });
  it('resolves concrete controller through real Nest', () =>
    expect(app.get(PricingController)).toBeInstanceOf(PricingController));
  it('HTTP contract create/read preserves canonical customer/reference and paired validation', async () => {
    const customer = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input());
    const payload = f.listInput({ customer_id: customer.id, contract_reference: 'SYNTHETIC-HTTP' });
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/price-lists',
      headers: headers(),
      payload,
    });
    expect(created.statusCode).toBe(201);
    const row = created.json<{ data: { id: string } }>().data;
    const read = await app.inject({
      method: 'GET',
      url: `/api/v1/price-lists/${row.id}`,
      headers: headers(),
    });
    expect(read.statusCode).toBe(200);
    expect(read.json<{ data: Record<string, unknown> }>().data).toMatchObject({
      customer_id: customer.id,
      contract_reference: 'SYNTHETIC-HTTP',
      version_no: 1,
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/price-lists',
          headers: headers(),
          payload: { ...payload, contract_reference: null },
        })
      ).statusCode,
    ).toBe(422);
  });
  it('anonymous 401, checker without master permission 403 and wrong company 403', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/price-lists' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/price-lists', headers: headers(f.checker) }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/price-lists',
          headers: { ...headers(), 'x-company-id': randomUUID() },
        })
      ).statusCode,
    ).toBe(403);
  });
  it('create/read/patch expose canonical envelope and ETag; stale and missing version reject', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/price-lists',
      headers: headers(),
      payload: f.listInput(),
    });
    expect(create.statusCode).toBe(201);
    expect(create.headers.etag).toBe('"v1"');
    const id = create.json<{ data: { id: string } }>().data.id;
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/price-lists/${id}`, headers: headers() }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/price-lists/${id}`,
          headers: headers(),
          payload: { name: 'Changed' },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/price-lists/${id}`,
          headers: { ...headers(), 'if-match': '"v1"' },
          payload: { name: 'Changed' },
        })
      ).headers.etag,
    ).toBe('"v2"');
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/price-lists/${id}`,
          headers: { ...headers(), 'if-match': '"v1"' },
          payload: { name: 'Stale' },
        })
      ).statusCode,
    ).toBe(409);
  });
  it('unknown tenant/state fields and binary numeric money are rejected', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/price-lists',
          headers: headers(),
          payload: { ...f.listInput(), active: true },
        })
      ).statusCode,
    ).toBe(422);
    const row = await f.service.save(f.actor, randomUUID(), f.listInput());
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/price-lists/${row.id}/items`,
          headers: headers(),
          payload: f.itemInput({ selling_price: 1.23 }),
        })
      ).statusCode,
    ).toBe(422);
  });
  it('canonical nested draft create/update/replay and missing policy fail closed', async () => {
    const list = await f.service.save(f.actor, randomUUID(), f.listInput()),
      h = headers(),
      url = `/api/v1/price-lists/${list.id}/items`;
    const a = await app.inject({ method: 'POST', url, headers: h, payload: f.itemInput() }),
      b = await app.inject({ method: 'POST', url, headers: h, payload: f.itemInput() });
    expect(a.statusCode).toBe(201);
    expect(b.json<{ data: unknown }>().data).toEqual(a.json<{ data: { id: string } }>().data);
    const row = a.json<{ data: { id: string } }>().data;
    const patch = await app.inject({
      method: 'PATCH',
      url: `${url}/${row.id}`,
      headers: { ...headers(), 'if-match': '"v1"' },
      payload: { selling_price: '42.00' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json<{ data: unknown }>().data).toMatchObject({
      active: false,
      version_no: 2,
      selling_price: '42.00',
    });
    const request = await app.inject({
      method: 'POST',
      url: `${url}/${row.id}/requests`,
      headers: { ...headers(), 'if-match': '"v2"' },
      payload: { reason: 'HTTP synthetic request' },
    });
    expect(request.statusCode).toBe(409);
    expect(request.json<{ error: { code: string } }>().error.code).toBe('STATE_CONFLICT');
  });
  it('HTTP successor preserves lineage, captured approval state, OCC and rejects predecessor relinking', async () => {
    await f.policy();
    const list = await f.service.save(f.actor, randomUUID(), f.listInput());
    const draft = await f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      r = await f.propose(draft);
    await f.actions.record(f.checker, r.id, randomUUID(), {
      action: 'APPROVE',
      expectedVersion: 1,
    });
    const url = `/api/v1/price-lists/${list.id}/items`;
    const created = await app.inject({
      method: 'POST',
      url,
      headers: headers(),
      payload: f.itemInput({
        effective_from: new Date(new Date(draft.effective_from).getTime() + 600000).toISOString(),
        supersedes_price_item_id: draft.id,
        supersedes_price_item_version_no: 2,
      }),
    });
    expect(created.statusCode).toBe(201);
    const item = created.json<{ data: { id: string } }>().data;
    expect(created.json<{ data: unknown }>().data).toMatchObject({
      active: false,
      supersedes_price_item_id: draft.id,
      supersedes_price_item_version_no: 2,
      approval_status: null,
    });
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `${url}/${item.id}`,
          headers: { ...headers(), 'if-match': '"v1"' },
          payload: { supersedes_price_item_id: null },
        })
      ).statusCode,
    ).toBe(422);
    const request = await app.inject({
      method: 'POST',
      url: `${url}/${item.id}/requests`,
      headers: { ...headers(), 'if-match': '"v1"' },
      payload: { reason: 'HTTP successor' },
    });
    expect(request.statusCode).toBe(201);
    const listed = await app.inject({ method: 'GET', url, headers: headers() });
    expect(
      listed
        .json<{ data: { id: string; approval_status: string }[] }>()
        .data.find((x) => x.id === item.id),
    ).toMatchObject({ approval_status: 'PENDING' });
  });
  it('HTTP contract request freezes schema 2 and independent canonical action activates exactly once', async () => {
    const customer = await f.customerService.saveCustomer(f.actor, randomUUID(), f.input());
    const list = await f.service.save(
      f.actor,
      randomUUID(),
      f.listInput({ customer_id: customer.id, contract_reference: 'HTTP-CONTRACT-LINEAGE' }),
    );
    const url = `/api/v1/price-lists/${list.id}/items`;
    const create = await app.inject({
      method: 'POST',
      url,
      headers: headers(),
      payload: f.itemInput(),
    });
    expect(create.statusCode).toBe(201);
    const item = create.json<{ data: { id: string } }>().data;
    const request = await app.inject({
      method: 'POST',
      url: `${url}/${item.id}/requests`,
      headers: { ...headers(), 'if-match': '"v1"' },
      payload: { reason: 'Synthetic contract approval' },
    });
    expect(request.statusCode).toBe(201);
    const r = request.json<{ data: { id: string } }>().data;
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/approval-requests/${r.id}`,
      headers: headers(f.checker),
    });
    expect(detail.statusCode).toBe(200);
    const actionUrl = `/api/v1/approval-requests/${r.id}/actions`,
      payload = { action: 'APPROVE', expected_version: 1 };
    expect(
      (await app.inject({ method: 'POST', url: actionUrl, headers: headers(), payload }))
        .statusCode,
    ).toBe(403);
    const h = headers(f.checker),
      approved = await app.inject({ method: 'POST', url: actionUrl, headers: h, payload });
    expect(approved.statusCode).toBe(201);
    expect(
      (await app.inject({ method: 'POST', url: actionUrl, headers: h, payload })).json<{
        data: unknown;
      }>().data,
    ).toEqual(approved.json<{ data: unknown }>().data);
    const read = await app.inject({ method: 'GET', url, headers: headers() });
    expect(read.json<{ data: unknown[] }>().data).toEqual([
      expect.objectContaining({
        id: item.id,
        customer_id: customer.id,
        contract_customer_id: customer.id,
        active: true,
        approval_status: 'APPROVED',
      }),
    ]);
  });
});
