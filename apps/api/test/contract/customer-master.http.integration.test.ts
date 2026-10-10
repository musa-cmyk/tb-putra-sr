import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { createTestDatabase } from '@tbpsr/testing';
import { signAccessToken } from '@tbpsr/security';
import { revokeAffectedUserSessions } from '@tbpsr/database';
import { sql } from 'kysely';
import { beforeAll, afterAll, it, expect, describe } from 'vitest';
import { customerFixture, type CustomerFixture } from '../helpers/customer.fixture.js';
import { customerPostgres } from '../helpers/customer-postgres.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { CustomerMasterModule } from '../../src/modules/customer-master/customer.module.js';
import {
  CustomerController,
  CustomerTypeController,
} from '../../src/modules/customer-master/customer.controller.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
describe('Batch 1A.1 HTTP real Nest DI and production guards', () => {
  let app: NestFastifyApplication, f: CustomerFixture, close: () => Promise<void>;
  beforeAll(async () => {
    const test = process.env.CUSTOMER_TEST_DATABASE_URL
      ? await customerPostgres()
      : await createTestDatabase();
    close = test.close;
    f = await customerFixture(test.database);
    class Infrastructure {}
    Global()(Infrastructure);
    Module({
      providers: [
        { provide: DATABASE, useValue: test.database },
        { provide: SERVER_CONFIG, useValue: f.config },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infrastructure);
    class Application {}
    Module({
      imports: [Infrastructure, IdentityAccessModule, CustomerMasterModule],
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
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: f.company, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': f.company,
    'idempotency-key': randomUUID(),
  });
  it.each([CustomerController, CustomerTypeController])(
    'concrete controller %s resolves through Nest container',
    (controller) => expect(app.get(controller)).toBeInstanceOf(controller),
  );
  it('create/detail/PATCH contract, ETag and masked-only response', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: headers(),
      payload: f.input({ identity_number: 'HTTP-PRIVATE', tax_number: 'HTTP-TAX-PRIVATE' }),
    });
    expect(create.statusCode).toBe(201);
    expect(create.headers.etag).toBe('"v1"');
    expect(create.body).not.toContain('HTTP-PRIVATE');
    const id = create.json<{ data: { id: string } }>().data.id;
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/customers/${id}`,
      headers: headers(),
    });
    expect(detail.json<{ data: unknown }>().data).toMatchObject({
      identity_number: 'MASKED',
      tax_number: 'MASKED',
    });
    const update = await app.inject({
      method: 'PATCH',
      url: `/api/v1/customers/${id}`,
      headers: { ...headers(), 'if-match': '"v1"' },
      payload: { alias: 'HTTP safe alias' },
    });
    expect(update.statusCode).toBe(200);
    expect(update.headers.etag).toBe('"v2"');
  });
  it('anonymous, missing permission and wrong company are rejected', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/customers' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/customers',
          headers: headers(f.noPermission),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/customers',
          headers: { ...headers(), 'x-company-id': randomUUID() },
        })
      ).statusCode,
    ).toBe(403);
  });
  it('Customer Type list/detail/create/update/replay preserve defaults and reject duplicate code', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/customer-types',
      headers: headers(),
      payload: { code: 'HTTP-TYPE', name: 'HTTP type' },
    });
    expect(created.statusCode).toBe(201);
    const row = created.json<{ data: { id: string } }>().data;
    const updateHeaders = { ...headers(), 'if-match': '"v1"' };
    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/customer-types/${row.id}`,
      headers: updateHeaders,
      payload: { name: 'Changed HTTP type' },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json<{ data: unknown }>().data).toMatchObject({
      version_no: 2,
      default_payment_term_days: 0,
      credit_allowed: false,
    });
    const replay = await app.inject({
      method: 'PATCH',
      url: `/api/v1/customer-types/${row.id}`,
      headers: updateHeaders,
      payload: { name: 'Changed HTTP type' },
    });
    expect(replay.json<{ data: unknown }>().data).toEqual(updated.json<{ data: unknown }>().data);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/customer-types/${row.id}`,
          headers: headers(),
        })
      ).headers.etag,
    ).toBe('"v2"');
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/customer-types?search=HTTP-TYPE',
      headers: headers(),
    });
    expect(list.json<{ data: unknown[] }>().data).toHaveLength(1);
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/customer-types',
      headers: headers(),
      payload: { code: 'HTTP-TYPE', name: 'Duplicate code' },
    });
    expect(duplicate.statusCode).toBe(409);
  });
  it('cursor pages/search/filter are deterministic and reject invalid or cross-view cursors', async () => {
    await f.service.saveCustomer(f.actor, randomUUID(), f.input({ name: 'Literal 100% customer' }));
    const first = await app.inject({
      method: 'GET',
      url: '/api/v1/customers?page_size=1',
      headers: headers(),
    });
    const a = first.json<{ data: Array<{ id: string }>; meta: { next_cursor: string } }>();
    expect(a.data).toHaveLength(1);
    expect(a.meta.next_cursor).toBeTruthy();
    const next = await app.inject({
      method: 'GET',
      url: `/api/v1/customers?page_size=1&cursor=${encodeURIComponent(a.meta.next_cursor)}`,
      headers: headers(),
    });
    expect(next.json<{ data: Array<{ id: string }> }>().data[0]?.id).not.toBe(a.data[0]?.id);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/customer-types?cursor=${encodeURIComponent(a.meta.next_cursor)}`,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(422);
    const corrupt = Buffer.from(
      JSON.stringify({
        identity: JSON.stringify([f.company, 'customer', null, null]),
        id: '-'.repeat(36),
      }),
    ).toString('base64url');
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/customers?cursor=${corrupt}`,
          headers: headers(),
        })
      ).statusCode,
    ).toBe(422);
    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/customers?search=100%25&active=true',
      headers: headers(),
    });
    expect(search.json<{ data: unknown[] }>().data).toHaveLength(1);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/customers?active=false',
          headers: headers(),
        })
      ).json<{ data: unknown[] }>().data,
    ).toHaveLength(0);
  });
  it('PATCH requires consistent If-Match, and create requires Idempotency-Key', async () => {
    const row = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/customers/${row.id}`,
          headers: headers(),
          payload: { alias: 'No header', expected_version: 1 },
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/customers/${row.id}`,
          headers: { ...headers(), 'if-match': '"v1"' },
          payload: { alias: 'Conflicting version', expected_version: 2 },
        })
      ).statusCode,
    ).toBe(422);
    const { 'idempotency-key': _key, ...missingKey } = headers();
    void _key;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/customers',
          headers: missingKey,
          payload: f.input(),
        })
      ).statusCode,
    ).toBe(422);
    expect((await f.service.detail(f.actor, 'customer', row.id)).version_no).toBe(1);
  });
  it('explicit company DENY wins and branch-only grant does not expand authority', async () => {
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.branchOnly.userId},'COMPANY',${f.company},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/customer-types',
          headers: headers(f.branchOnly),
        })
      ).statusCode,
    ).toBe(403);
    await sql`DELETE FROM user_scopes WHERE user_id=${f.branchOnly.userId}`.execute(f.db);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.branchOnly.userId},'BRANCH',${randomUUID()},'ALLOW',${f.actor.userId})`.execute(
      f.db,
    );
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/customers',
          headers: headers(f.branchOnly),
        })
      ).statusCode,
    ).toBe(403);
  });
  it('cross-tenant guessed IDs do not disclose data', async () => {
    const other = await customerFixture(f.db),
      row = await other.service.saveCustomer(other.actor, randomUUID(), other.input());
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/customers/${row.id}`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain(typeof row.name === 'string' ? row.name : '');
  });
  it.each([
    { active: false },
    { company_id: randomUUID() },
    { credit_limit: '1000' },
    { identity_number_encrypted: 'plaintext' },
  ])('rejects invalid PATCH %j', async (payload) => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/customers/${randomUUID()}`,
      headers: headers(),
      payload,
    });
    expect(response.statusCode).toBe(422);
  });
  it('invalid type and duplicate key produce canonical errors without echoing private input', async () => {
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: headers(),
      payload: f.input({ customer_type_id: randomUUID(), identity_number: 'HIDDEN-INVALID' }),
    });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.body).not.toContain('HIDDEN-INVALID');
    const requestHeaders = headers(),
      input = f.input();
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: requestHeaders,
      payload: input,
    });
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: requestHeaders,
      payload: input,
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json<{ data: unknown }>().data).toEqual(first.json<{ data: unknown }>().data);
    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/customers',
      headers: requestHeaders,
      payload: { ...input, name: 'Changed' },
    });
    expect(conflict.json<{ error: { code: string } }>().error.code).toBe('IDEMPOTENCY_CONFLICT');
  });
  it.each([
    [
      'customer-contacts',
      'contacts',
      'customer_contact',
      { name: 'HTTP contact', is_primary: true },
    ],
    [
      'customer-addresses',
      'addresses',
      'customer_address',
      {
        address_type: 'BILLING',
        label: 'HTTP address',
        address_line: 'Synthetic address',
        is_default: true,
      },
    ],
  ] as const)(
    'Batch 1A.2 real guards and canonical routes: %s',
    async (resource, nested, _kind, fields) => {
      const parent = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
      const created = await app.inject({
        method: 'POST',
        url: `/api/v1/customers/${parent.id}/${nested}`,
        headers: headers(),
        payload: fields,
      });
      expect(created.statusCode).toBe(201);
      expect(created.headers.etag).toBe('"v1"');
      const row = created.json<{ data: { id: string; customer_id: string } }>().data;
      expect(row.customer_id).toBe(parent.id);
      const root = await app.inject({
        method: 'GET',
        url: `/api/v1/${resource}?customer_id=${parent.id}`,
        headers: headers(),
      });
      expect(root.json<{ data: unknown[] }>().data).toHaveLength(1);
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/${resource}/${row.id}`,
            headers: headers(),
          })
        ).headers.etag,
      ).toBe('"v1"');
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/${resource}`,
            headers: headers(f.noPermission),
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/customers/${parent.id}/${nested}`,
            headers: headers(),
            payload: { ...fields, customer_id: randomUUID() },
          })
        ).statusCode,
      ).toBe(422);
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/v1/${resource}/${row.id}`,
            headers: { ...headers(), 'if-match': '"v1"' },
            payload: { active: false },
          })
        ).statusCode,
      ).toBe(422);
      const updated = await app.inject({
        method: 'PATCH',
        url: `/api/v1/${resource}/${row.id}`,
        headers: { ...headers(), 'if-match': '"v1"' },
        payload:
          resource === 'customer-contacts'
            ? { role_title: 'HTTP changed' }
            : { city: 'HTTP changed' },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.headers.etag).toBe('"v2"');
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/${resource}/${row.id}/deactivate`,
            headers: { ...headers(), 'if-match': '"v2"' },
            payload: {},
          })
        ).statusCode,
      ).toBe(422);
      const other = await customerFixture(f.db);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/${resource}`,
            headers: headers(),
            payload: {
              ...fields,
              customer_id: (
                await other.service.saveCustomer(other.actor, randomUUID(), other.input())
              ).id,
            },
          })
        ).statusCode,
      ).toBe(404);
    },
  );
  it.each([
    ['customers', 'customer', 'CUSTOMER'],
    ['customer-types', 'customer_type', 'CUSTOMER_TYPE'],
    ['customer-contacts', 'customer_contact', 'CUSTOMER_CONTACT'],
    ['customer-addresses', 'customer_address', 'CUSTOMER_ADDRESS'],
  ] as const)(
    'K-CUS-06 canonical lifecycle HTTP/ETag/reason guards: %s',
    async (route, kind, module) => {
      const parent = await f.service.saveCustomer(f.actor, randomUUID(), f.input());
      const row =
        kind === 'customer'
          ? parent
          : kind === 'customer_type'
            ? await f.service.saveType(f.actor, randomUUID(), {
                code: randomUUID().slice(0, 32),
                name: 'HTTP unused type',
              })
            : await f.service.saveChild(f.actor, kind, randomUUID(), {
                customer_id: parent.id,
                ...(kind === 'customer_contact'
                  ? { name: 'HTTP lifecycle contact', is_primary: true }
                  : {
                      address_type: 'DELIVERY',
                      label: 'HTTP lifecycle',
                      address_line: 'Synthetic',
                      is_default: true,
                    }),
              });
      const reasonId = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${reasonId},${f.company},${module},${reasonId},'Synthetic HTTP lifecycle',${f.actor.userId})`.execute(
        f.db,
      );
      const url = `/api/v1/${route}/${row.id}/deactivate`;
      expect(
        (await app.inject({ method: 'POST', url, payload: { reason_code_id: reasonId } }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers(f.noPermission), 'if-match': '"v1"' },
            payload: { reason_code_id: reasonId },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...headers(), 'if-match': '"v1"' },
            payload: {},
          })
        ).statusCode,
      ).toBe(422);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: headers(),
            payload: { reason_code_id: reasonId },
          })
        ).statusCode,
      ).toBe(422);
      const wrongModule = randomUUID();
      await sql`INSERT INTO reason_codes(id,company_id,module,code,name,created_by)
      VALUES(${wrongModule},${f.company},'INVENTORY',${wrongModule},'Synthetic forbidden reason',${f.actor.userId})`.execute(
        f.db,
      );
      const invalid = await app.inject({
        method: 'POST',
        url,
        headers: { ...headers(), 'if-match': '"v1"' },
        payload: { reason_code_id: wrongModule },
      });
      expect(invalid.statusCode).toBe(422);
      const commandHeaders = { ...headers(), 'if-match': '"v1"' },
        payload = { reason_code_id: reasonId };
      const result = await app.inject({ method: 'POST', url, headers: commandHeaders, payload });
      if (kind === 'customer_contact') {
        expect(result.statusCode).toBe(200);
        expect(result.headers.etag).toBe('"v2"');
        expect(result.json<{ data: unknown }>().data).toMatchObject({
          active: false,
          version_no: 2,
          is_primary: true,
        });
        const replay = await app.inject({ method: 'POST', url, headers: commandHeaders, payload });
        expect(replay.statusCode).toBe(200);
        expect(replay.json<{ data: unknown }>().data).toEqual(
          result.json<{ data: unknown }>().data,
        );
        expect(
          (
            await app.inject({
              method: 'POST',
              url,
              headers: { ...headers(), 'if-match': '"v1"' },
              payload,
            })
          ).json<{ error: { code: string } }>().error.code,
        ).toBe('VERSION_CONFLICT');
        const historical = await app.inject({
          method: 'GET',
          url: `/api/v1/${route}/${row.id}`,
          headers: headers(),
        });
        expect(historical.statusCode).toBe(200);
        expect(historical.json<{ data: unknown }>().data).toMatchObject({
          active: false,
          version_no: 2,
        });
      } else {
        expect(result.statusCode).toBe(409);
        expect(result.json<{ error: { code: string } }>().error.code).toBe(
          'DEPENDENCY_UNAVAILABLE',
        );
      }
    },
  );
  it('revoked session cannot read or create', async () => {
    await f.db.transaction().execute((trx) =>
      revokeAffectedUserSessions(trx, f.audit, f.outbox, {
        actor: f.actor,
        userId: f.actor.userId,
        reason: 'HTTP isolated regression',
      }),
    );
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/customers', headers: headers() }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/customers',
          headers: headers(),
          payload: f.input(),
        })
      ).statusCode,
    ).toBe(401);
  });
});
