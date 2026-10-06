import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import { chromium, expect as browserExpect, type Page } from '@playwright/test';
import type { Database, JsonValue } from '@tbpsr/database';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import {
  config,
  password,
  uatFixture,
  checkerTestDatabase,
} from '../../../../tools/bootstrap-uat-checker/test/fixtures.js';
import {
  setupUatApprovalPolicies,
  assertLocalApprovalSetup,
  UAT_CONVERSION_ACTIONS,
} from '../../src/local-uat/approval-setup.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import { ReferenceMasterModule } from '../../src/modules/reference-master/reference-master.module.js';
import { OrganizationContextModule } from '../../src/modules/organization-context/organization-context.module.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';

describe('F1-A / AC-MST-01 / AC-APR-01 explicit UAT configuration and real HTTP maker-checker', () => {
  let db: Database;
  let close: () => Promise<void>;
  let app: NestFastifyApplication;
  let f: Awaited<ReturnType<typeof uatFixture>>;
  let checkerToken: string;
  beforeAll(async () => {
    ({ database: db, close } = await checkerTestDatabase());
    f = await uatFixture(db, true, process.env.RUN_UAT_BROWSER === 'true');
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
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: {
        origin: 'https://ops.test',
        'sec-fetch-site': 'same-origin',
        'x-tbpsr-routed-host': f.hostname,
        'idempotency-key': randomUUID(),
      },
      payload: { username: f.input.checkerUsername, password, client_type: 'OPERATIONS_WEB' },
    });
    expect(login.statusCode).toBe(200);
    checkerToken = login.json<{ data: { access_token: string } }>().data.access_token;
  }, 60000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });
  const headers = (token = f.token) => ({
    authorization: `Bearer ${token}`,
    'x-company-id': f.actor.companyId,
    'idempotency-key': randomUUID(),
  });
  async function post(path: string, payload: unknown, token = f.token) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/${path}`,
      headers: headers(token),
      payload: payload as Record<string, unknown>,
    });
  }
  async function sku() {
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const create = async (path: string, payload: unknown) => {
      const response = await post(path, payload);
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ data: { id: string; version_no: number } }>().data;
    };
    const category = await create('master/categories', {
      code: `CAT-${suffix}`,
      name: `UAT category ${suffix}`,
    });
    const base = await create('master/units', {
      code: `PCS-${suffix}`,
      name: `Piece ${suffix}`,
      dimension: 'COUNT',
      decimal_scale: 0,
    });
    const box = await create('master/units', {
      code: `BOX-${suffix}`,
      name: `Box ${suffix}`,
      dimension: 'COUNT',
      decimal_scale: 0,
    });
    const product = await create('master/products', {
      code: `P-${suffix}`,
      name: `UAT product ${suffix}`,
      category_id: category.id,
    });
    const item = await create(`master/products/${product.id}/skus`, {
      sku: `SKU-${suffix}`,
      base_unit_id: base.id,
    });
    return { ...item, boxId: box.id, productId: product.id, skuCode: `SKU-${suffix}` };
  }
  const proposal = (s: { boxId: string; version_no: number }) => ({
    unit_id: s.boxId,
    conversion_to_base: '12.00000000',
    allow_sales: true,
    allow_purchase: true,
    effective_from: new Date(Date.now() + 3600000).toISOString(),
    expected_version: s.version_no,
  });
  async function lineage(id: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/master/skus/${id}/units`,
      headers: headers(),
    });
    expect(response.statusCode).toBe(200);
    return response.json<{
      data: {
        sku: { version_no: number };
        revisions: Array<{
          id: string;
          unit_id: string;
          active: boolean;
          conversion_to_base: string;
          revision_no: number;
        }>;
      };
    }>().data;
  }
  it('policy absent fails closed with no pending request or conversion', async () => {
    const s = await sku();
    const response = await post(`master/skus/${s.id}/units/requests`, proposal(s));
    expect(response.statusCode).toBe(409);
    expect(response.json<unknown>()).toMatchObject({
      error: { message: 'No effective approval policy applies' },
    });
    expect((await lineage(s.id)).revisions).toHaveLength(1);
  });
  it('creates three exact policies and steps; identical replay preserves evidence and maker session', async () => {
    const first = await setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername);
    expect(first.policy_ids).toHaveLength(3);
    const policies = (
      await sql<{
        action_code: string;
        scope_id: string;
        condition_json: JsonValue;
        expires_after_minutes: number | null;
      }>`SELECT action_code,scope_id,condition_json,expires_after_minutes FROM approval_policies WHERE company_id=${f.actor.companyId} ORDER BY action_code`.execute(
        db,
      )
    ).rows;
    expect(policies.map((p) => p.action_code).sort()).toEqual([...UAT_CONVERSION_ACTIONS].sort());
    for (const p of policies)
      expect(p).toMatchObject({
        scope_id: f.actor.companyId,
        condition_json: {},
        expires_after_minutes: null,
      });
    expect(
      (
        await sql`SELECT step_no,min_approvals,allow_self_approval FROM approval_policy_steps WHERE company_id=${f.actor.companyId}`.execute(
          db,
        )
      ).rows,
    ).toEqual(
      Array.from({ length: 3 }, () => ({
        step_no: 1,
        min_approvals: 1,
        allow_self_approval: false,
      })),
    );
    expect(
      (await setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername)).replayed,
    ).toBe(true);
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE company_id=${f.actor.companyId} AND action='uat.approval_setup.completed'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1);
    await expect(f.auth.validateAccessToken(f.token, randomUUID())).resolves.toMatchObject({
      userId: f.actor.userId,
    });
  });
  it('real independent login/inbox/final action activates exactly once and increments SKU version', async () => {
    const s = await sku();
    const response = await post(`master/skus/${s.id}/units/requests`, proposal(s));
    expect(response.statusCode).toBe(201);
    const approval = response.json<{ data: { id: string; version_no: number; status: string } }>()
      .data;
    expect(approval.status).toBe('PENDING');
    expect((await lineage(s.id)).revisions).toHaveLength(1);
    const inbox = await app.inject({
      method: 'GET',
      url: '/api/v1/approval-requests',
      headers: headers(checkerToken),
    });
    expect(inbox.statusCode).toBe(200);
    expect(inbox.json<{ data: Array<{ id: string }> }>().data.map((r) => r.id)).toContain(
      approval.id,
    );
    const denied = await post(`approval-requests/${approval.id}/actions`, {
      action: 'APPROVE',
      expected_version: 1,
    });
    expect(denied.statusCode).toBe(403);
    const key = randomUUID(),
      command = { action: 'APPROVE', expected_version: 1 };
    const approve = () =>
      app.inject({
        method: 'POST',
        url: `/api/v1/approval-requests/${approval.id}/actions`,
        headers: { ...headers(checkerToken), 'idempotency-key': key },
        payload: command,
      });
    expect((await approve()).statusCode).toBe(201);
    expect((await approve()).statusCode).toBe(201);
    const current = await lineage(s.id);
    expect(current.sku.version_no).toBe(s.version_no + 1);
    expect(current.revisions.find((r) => r.unit_id === s.boxId)).toMatchObject({
      active: true,
      conversion_to_base: '12.00000000',
      revision_no: 1,
    });
    expect(
      (
        await sql<{
          status: string;
        }>`SELECT status FROM approval_requests WHERE id=${approval.id}`.execute(db)
      ).rows[0]?.status,
    ).toBe('APPROVED');
    expect(
      (
        await sql`SELECT id FROM outbox_events WHERE company_id=${f.actor.companyId} AND event_type='master.sku_unit.changed' AND payload_json->'revision'->>'sku_id'=${s.id}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('rejects duplicate open proposals and REJECT leaves the subject unchanged', async () => {
    const s = await sku();
    const p = proposal(s);
    const response = await post(`master/skus/${s.id}/units/requests`, p);
    expect(response.statusCode).toBe(201);
    const id = response.json<{ data: { id: string } }>().data.id;
    expect((await post(`master/skus/${s.id}/units/requests`, p)).statusCode).toBe(409);
    expect(
      (
        await post(
          `approval-requests/${id}/actions`,
          { action: 'REJECT', comment: 'Not approved', expected_version: 1 },
          checkerToken,
        )
      ).statusCode,
    ).toBe(201);
    expect((await lineage(s.id)).revisions).toHaveLength(1);
  });
  it('runs supersede and deactivate through the same policy and checker HTTP path', async () => {
    const s = await sku();
    const approve = async (path: string, p: unknown) => {
      const response = await post(path, p);
      expect(response.statusCode).toBe(201);
      const id = response.json<{ data: { id: string } }>().data.id;
      const decision = await post(
        `approval-requests/${id}/actions`,
        { action: 'APPROVE', expected_version: 1 },
        checkerToken,
      );
      expect(decision.statusCode).toBe(201);
    };
    await approve(`master/skus/${s.id}/units/requests`, proposal(s));
    let current = await lineage(s.id);
    let alternate = current.revisions.find((r) => r.unit_id === s.boxId)!;
    await approve(`master/sku-units/${alternate.id}/supersede-requests`, {
      conversion_to_base: '24.00000000',
      allow_sales: true,
      allow_purchase: true,
      effective_from: new Date(Date.now() + 7200000).toISOString(),
      expected_version: current.sku.version_no,
    });
    current = await lineage(s.id);
    alternate = current.revisions.find((r) => r.unit_id === s.boxId && r.revision_no === 2)!;
    await approve(`master/sku-units/${alternate.id}/deactivate-requests`, {
      effective_from: new Date(Date.now() + 10800000).toISOString(),
      expected_version: current.sku.version_no,
    });
    expect(
      (await lineage(s.id)).revisions.find((r) => r.unit_id === s.boxId && r.revision_no === 3)
        ?.active,
    ).toBe(false);
  });
  it.each(['inactive', 'expired'])(
    'fails closed for %s policies and refuses ceremony adoption',
    async (mode) => {
      const s = await sku();
      const policy = (
        await sql<{
          id: string;
        }>`SELECT id FROM approval_policies WHERE company_id=${f.actor.companyId} AND action_code='master.sku_unit.create_alternate'`.execute(
          db,
        )
      ).rows[0]!;
      try {
        if (mode === 'inactive')
          await sql`UPDATE approval_policies SET active=false WHERE id=${policy.id}`.execute(db);
        else
          await sql`UPDATE approval_policies SET effective_from=now()-interval '2 days',effective_to=now()-interval '1 day' WHERE id=${policy.id}`.execute(
            db,
          );
        const result = await post(`master/skus/${s.id}/units/requests`, proposal(s));
        expect(result.statusCode).toBe(409);
        expect(result.json<unknown>()).toMatchObject({
          error: { message: 'No effective approval policy applies' },
        });
        await expect(
          setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername),
        ).rejects.toThrow('Incompatible');
        expect((await lineage(s.id)).revisions).toHaveLength(1);
      } finally {
        await sql`UPDATE approval_policies SET active=true,effective_from=now()-interval '1 minute',effective_to=NULL WHERE id=${policy.id}`.execute(
          db,
        );
      }
    },
  );
  it('database rejects overlapping policies, while the ceremony refuses competing scope configuration', async () => {
    const p = (
      await sql<{
        id: string;
      }>`SELECT id FROM approval_policies WHERE company_id=${f.actor.companyId} AND action_code='master.sku_unit.create_alternate'`.execute(
        db,
      )
    ).rows[0]!;
    const insert = (scopeType: string, scopeId: string | null) =>
      sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by)
      VALUES (${randomUUID()},${f.actor.companyId},'master','master.sku_unit.create_alternate',${scopeType},${scopeId},'{}',now()-interval '1 minute',${f.actor.userId})`.execute(
        db,
      );
    await expect(insert('COMPANY', f.actor.companyId)).rejects.toThrow();
    const branch = randomUUID();
    await sql`INSERT INTO branches(id,company_id,code,name,address_json,created_by) VALUES (${branch},${f.actor.companyId},${branch.slice(0, 8)},'Other scope','{}',${f.actor.userId})`.execute(
      db,
    );
    await insert('BRANCH', branch);
    try {
      await expect(
        setupUatApprovalPolicies(db, config, f.actor, f.input.checkerUsername),
      ).rejects.toThrow('Incompatible');
    } finally {
      await sql`DELETE FROM approval_policies WHERE company_id=${f.actor.companyId} AND action_code='master.sku_unit.create_alternate' AND id<>${p.id}`.execute(
        db,
      );
    }
  });
  it('stale subject final approval rolls back action, activation and evidence', async () => {
    const s = await sku();
    const response = await post(`master/skus/${s.id}/units/requests`, proposal(s));
    expect(response.statusCode).toBe(201);
    const id = response.json<{ data: { id: string } }>().data.id;
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/master/skus/${s.id}`,
      headers: headers(),
      payload: { sales_enabled: false, expected_version: s.version_no },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    const decision = await post(
      `approval-requests/${id}/actions`,
      { action: 'APPROVE', expected_version: 1 },
      checkerToken,
    );
    expect(decision.statusCode, decision.body).toBe(409);
    expect(decision.json<unknown>()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
    expect((await lineage(s.id)).revisions).toHaveLength(1);
    expect(
      (await sql`SELECT id FROM approval_actions WHERE approval_request_id=${id}`.execute(db)).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql<{ status: string }>`SELECT status FROM approval_requests WHERE id=${id}`.execute(
          db,
        )
      ).rows[0]?.status,
    ).toBe('PENDING');
  });
  it('same-user approval is forbidden even when the maker has checker permission and step role', async () => {
    const s = await sku();
    const response = await post(`master/skus/${s.id}/units/requests`, proposal(s));
    expect(response.statusCode).toBe(201);
    const id = response.json<{ data: { id: string } }>().data.id;
    // Fixture-only authority change exercises the engine's independent maker-checker rule.
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${f.actor.companyId},${f.actor.userId},${f.checker!.role_id},now()-interval '1 minute',${f.actor.userId})`.execute(
      db,
    );
    try {
      const result = await post(`approval-requests/${id}/actions`, {
        action: 'APPROVE',
        expected_version: 1,
      });
      expect(result.statusCode).toBe(403);
      expect(result.json<unknown>()).toMatchObject({
        error: { message: 'Maker cannot approve this request' },
      });
    } finally {
      await sql`UPDATE user_roles SET effective_to=now() WHERE company_id=${f.actor.companyId} AND user_id=${f.actor.userId} AND role_id=${f.checker!.role_id}`.execute(
        db,
      );
    }
  });
  it('an authenticated unrelated role with approval permissions cannot act on the checker step', async () => {
    const s = await sku();
    const response = await post(`master/skus/${s.id}/units/requests`, proposal(s));
    expect(response.statusCode).toBe(201);
    const requestId = response.json<{ data: { id: string } }>().data.id;
    const userId = randomUUID(),
      roleId = randomUUID(),
      username = `unrelated-${randomUUID().slice(0, 8)}`;
    const { hashPassword } = await import('@tbpsr/security');
    const hash = await hashPassword(password, config.password.pepper, config.password.pepperId);
    // Test fixture has the same two permissions but a different policy step role.
    await sql`INSERT INTO users(id,company_id,username,password_hash,account_status,created_by) VALUES (${userId},${f.actor.companyId},${username},${hash},'ACTIVE',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO roles(id,company_id,code,name,created_by) VALUES (${roleId},${f.actor.companyId},${username},${username},${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.actor.companyId},${roleId},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('approval.request.read','approval.action.create')`.execute(
      db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES (${f.actor.companyId},${userId},${roleId},now()-interval '1 minute',${f.actor.userId})`.execute(
      db,
    );
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES (${f.actor.companyId},${userId},'COMPANY',${f.actor.companyId},'ALLOW',${f.actor.userId})`.execute(
      db,
    );
    const login = await f.auth.login(
      f.actor.companyId,
      randomUUID(),
      'unrelated-test',
      randomUUID(),
      { username, password, client_type: 'OPERATIONS_WEB' },
    );
    if ('error' in login || typeof login.data.access_token !== 'string')
      throw new Error('Unrelated login failed');
    const denied = await post(
      `approval-requests/${requestId}/actions`,
      { action: 'APPROVE', expected_version: 1 },
      login.data.access_token,
    );
    expect(denied.statusCode).toBe(403);
    expect((await lineage(s.id)).revisions).toHaveLength(1);
    await expect(
      setupUatApprovalPolicies(db, config, { ...f.actor, userId }, f.input.checkerUsername),
    ).rejects.toThrow('administrative');
  });
  it('setup refuses nonlocal/production and incompatible replay drift', async () => {
    expect(() => assertLocalApprovalSetup('production', config.databaseUrl)).toThrow();
    expect(() =>
      assertLocalApprovalSetup('development', config.databaseUrl, 'production'),
    ).toThrow();
    expect(() => assertLocalApprovalSetup('development', 'postgresql://x:y@remote/db')).toThrow();
    const isolated = await uatFixture(db);
    await setupUatApprovalPolicies(db, config, isolated.actor, isolated.input.checkerUsername);
    await sql`UPDATE approval_policy_steps SET allow_self_approval=true WHERE company_id=${isolated.actor.companyId}`.execute(
      db,
    );
    await expect(
      setupUatApprovalPolicies(db, config, isolated.actor, isolated.input.checkerUsername),
    ).rejects.toThrow('Incompatible');
  });
  it.skipIf(process.env.RUN_UAT_BROWSER !== 'true')(
    'real Operations browser maker proposal and independent checker approval',
    async () => {
      const browser = await chromium.launch({
        headless: true,
        channel: process.env.UAT_BROWSER_CHANNEL,
        args: ['--host-resolver-rules=MAP *.localhost 127.0.0.1'],
      });
      try {
        const makerContext = await browser.newContext();
        const checkerContext = await browser.newContext();
        const maker = await makerContext.newPage();
        const checker = await checkerContext.newPage();
        const baseUrl = `http://${f.hostname}:13000`;
        const login = async (page: Page, username: string) => {
          await page.goto(`${baseUrl}/login`);
          await page.locator('#username').fill(username);
          await page.locator('#password').fill(password);
          const responsePromise = page.waitForResponse(
            (r) => r.url().endsWith('/api/v1/auth/login') && r.request().method() === 'POST',
          );
          const profilePromise = page.waitForResponse(
            (r) => r.url().endsWith('/api/v1/me') && r.request().method() === 'GET',
          );
          await page.getByRole('button', { name: 'Masuk', exact: true }).click();
          const response = await responsePromise;
          expect(
            response.status(),
            response.status() === 200 ? 'Authenticated' : await response.text(),
          ).toBe(200);
          const profile = await profilePromise;
          expect(
            profile.status(),
            profile.status() === 200 ? 'Profile loaded' : await profile.text(),
          ).toBe(200);
          await browserExpect(page).not.toHaveURL(/\/login$/, { timeout: 30000 });
        };
        await login(maker, f.input.administratorUsername);
        await login(checker, f.input.checkerUsername);
        const s = await sku();
        await maker.goto(`${baseUrl}/master/products/${s.productId}`);
        await maker.getByRole('button', { name: new RegExp(s.skuCode) }).click();
        await maker.getByRole('button', { name: 'Ajukan unit alternatif', exact: true }).click();
        await maker.locator('select[name="unit"]').selectOption(s.boxId);
        await maker.getByLabel('Faktor ke unit dasar').fill('12');
        await maker
          .getByLabel('Efektif mulai')
          .fill(new Date(Date.now() + 86400000).toISOString().slice(0, 16));
        await maker
          .getByRole('button', { name: 'Ajukan unit alternatif', exact: true })
          .last()
          .click();
        await browserExpect(maker.getByText(/Proposal persetujuan berhasil dibuat/)).toBeVisible();
        const request = (
          await sql<{
            id: string;
            document_no: string;
            status: string;
          }>`SELECT id,document_no,status FROM approval_requests WHERE company_id=${f.actor.companyId} AND subject_id=${s.id}`.execute(
            db,
          )
        ).rows[0]!;
        expect(request.status).toBe('PENDING');
        expect((await lineage(s.id)).revisions).toHaveLength(1);
        await checker.goto(`${baseUrl}/approvals`);
        await browserExpect(checker.getByRole('link', { name: request.document_no })).toBeVisible();
        await checker.getByRole('link', { name: request.document_no }).click();
        await checker.getByRole('button', { name: 'Setujui', exact: true }).click();
        const actionPromise = checker.waitForResponse(
          (r) =>
            r.url().endsWith(`/approval-requests/${request.id}/actions`) &&
            r.request().method() === 'POST',
        );
        await checker.getByRole('button', { name: 'Konfirmasi tindakan', exact: true }).click();
        const actionResponse = await actionPromise;
        expect(
          actionResponse.status(),
          actionResponse.status() === 201 ? 'Approved' : await actionResponse.text(),
        ).toBe(201);
        expect(
          (
            await sql<{
              status: string;
            }>`SELECT status FROM approval_requests WHERE id=${request.id}`.execute(db)
          ).rows[0]?.status,
        ).toBe('APPROVED');
        expect((await lineage(s.id)).sku.version_no).toBe(s.version_no + 1);
        await maker.reload();
        await maker.getByRole('button', { name: new RegExp(s.skuCode) }).click();
        await browserExpect(maker.getByText('12.00000000', { exact: true })).toBeVisible();
      } finally {
        await browser.close();
      }
    },
    120000,
  );
  it('serializes concurrent policy ceremonies without partial or duplicate configuration', async () => {
    const isolated = await uatFixture(db);
    const results = await Promise.all([
      setupUatApprovalPolicies(db, config, isolated.actor, isolated.input.checkerUsername),
      setupUatApprovalPolicies(db, config, isolated.actor, isolated.input.checkerUsername),
    ]);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(results[0].policy_ids).toEqual(results[1].policy_ids);
    expect(
      (
        await sql`SELECT id FROM approval_policy_steps WHERE company_id=${isolated.actor.companyId}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(3);
  });
  it('rolls all three supported policy writes and their evidence back together', async () => {
    const isolated = await uatFixture(db);
    class Failure extends OutboxService {
      override async append(...args: Parameters<OutboxService['append']>): Promise<string> {
        if (args[1].eventType === 'uat.approval_setup.completed')
          throw new Error('injected failure');
        return super.append(...args);
      }
    }
    await expect(
      setupUatApprovalPolicies(db, config, isolated.actor, isolated.input.checkerUsername, {
        audit: new AuditService(),
        idempotency: new IdempotencyService(),
        outbox: new Failure(),
      }),
    ).rejects.toThrow('injected');
    expect(
      (
        await sql`SELECT id FROM approval_policies WHERE company_id=${isolated.actor.companyId}`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await sql`SELECT id FROM audit_logs WHERE company_id=${isolated.actor.companyId} AND action='admin.approval_policy.created'`.execute(
          db,
        )
      ).rows,
    ).toHaveLength(0);
  });
});
