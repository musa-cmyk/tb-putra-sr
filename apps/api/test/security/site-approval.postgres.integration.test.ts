import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Global, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { signAccessToken } from '@tbpsr/security';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicFixture } from '../helpers/public.fixture.js';
import { DATABASE, SERVER_CONFIG } from '../../src/infrastructure/tokens.js';
import { PublicCatalogModule } from '../../src/modules/public-catalog/public-catalog.module.js';
import { SitePublicationService } from '../../src/modules/public-catalog/site-publication.service.js';
import { SiteApprovalRequestService } from '../../src/modules/public-catalog/site-approval-request.service.js';
import { ApprovalActionService } from '../../src/modules/approvals/approval-action.service.js';
import type { ApprovalRequestCreated } from '../../src/modules/approvals/approval-request.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdentityAccessModule } from '../../src/modules/identity-access/identity-access.module.js';
import {
  AuthenticationGuard,
  AuthorizationGuard,
} from '../../src/modules/identity-access/auth.guard.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { siteApprovalRequest } from '../../src/modules/public-catalog/publication.schemas.js';
import { siteApprovalBrowser } from '../helpers/site-approval-browser.js';

describe.skipIf(
  !process.env.PRICING_TEST_DATABASE_URL || process.env.PRICING_TEST_DISPOSABLE !== 'true',
)('PUB-APR-001..008 persetujuan situs PostgreSQL/browser', () => {
  let f: Awaited<ReturnType<typeof publicFixture>>,
    app: NestFastifyApplication,
    site: SitePublicationService,
    requests: SiteApprovalRequestService,
    actions: ApprovalActionService;
  beforeEach(async () => {
    f = await publicFixture({ host: 'apr-' + randomUUID() + '.localhost' });
    await sql`INSERT INTO role_permissions(company_id,role_id,permission_id,effect,created_by) SELECT ${f.company},${f.role},id,'ALLOW',${f.actor.userId} FROM permissions WHERE code IN ('public.site.read','public.site.preview','public.site.publish') ON CONFLICT DO NOTHING`.execute(
      f.db,
    );
    class Infra {}
    Global()(Infra);
    Module({
      providers: [
        { provide: DATABASE, useValue: f.db },
        { provide: SERVER_CONFIG, useValue: { ...f.config, trustedProxyCidrs: ['127.0.0.1/32'] } },
      ],
      exports: [DATABASE, SERVER_CONFIG],
    })(Infra);
    class Application {}
    Module({
      imports: [Infra, IdentityAccessModule, PublicCatalogModule],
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
    site = app.get(SitePublicationService);
    requests = app.get(SiteApprovalRequestService);
    actions = app.get(ApprovalActionService);
  }, 60000);
  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    await f?.close();
  });
  const headers = (actor = f.actor) => ({
    authorization: `Bearer ${signAccessToken({ iss: f.config.jwt.issuer, aud: f.config.jwt.audience, sub: actor.userId, company_id: actor.companyId, session_id: actor.sessionId, security_epoch: actor.securityEpoch }, f.config.jwt.privateKeyPem, f.config.jwt.accessTtlSeconds).token}`,
    'x-company-id': actor.companyId,
  });
  const policy = async (
    action = 'public.site.publish',
    role: string | null = f.checkerRole,
    scopeId: string | null = f.company,
  ) => {
    const id = randomUUID();
    await sql`INSERT INTO approval_policies(id,company_id,module,action_code,scope_type,scope_id,condition_json,effective_from,created_by) VALUES(${id},${f.company},'public',${action},'COMPANY',${scopeId},'{}',now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    await sql`INSERT INTO approval_policy_steps(id,company_id,approval_policy_id,step_no,approver_role_id,min_approvals,allow_self_approval,created_by) VALUES(${randomUUID()},${f.company},${id},1,${role},1,false,${f.actor.userId})`.execute(
      f.db,
    );
    return id;
  };
  const body = async (action: 'PUBLISH' | 'UNPUBLISH' = 'PUBLISH') => {
    const current = await site.read(f.actor);
    return {
      action,
      expected_version: current.publication.version_no,
      expected_setting_versions: Object.fromEntries(
        [
          'publication',
          'profile',
          'hero',
          'contact',
          'price_policy',
          'availability_policy',
          'featured_policy',
          'promotion',
          'analytics',
        ].map((key) => [
          'public_site.' + key,
          current.settings.find((row) => row.key === 'public_site.' + key)?.version_no ?? 0,
        ]),
      ),
      ...(action === 'PUBLISH'
        ? {
            candidate: {
              profile: { name: 'Situs setelah persetujuan Data contoh' },
              hero: { title: 'Pembuka disetujui' },
              contact: { whatsapp: '6280000000000' },
              price_policy: { mode: 'CONTACT_FOR_PRICE' },
              featured_policy: { mode: 'MANUAL', product_ids: [f.product.id] },
            },
          }
        : {}),
    };
  };
  const create = async (action: 'PUBLISH' | 'UNPUBLISH' = 'PUBLISH', key = randomUUID()) => {
    const input = siteApprovalRequest.parse(await body(action));
    return {
      input,
      key,
      receipt: await requests.create(f.actor, key, input.expected_version!, input),
    };
  };
  const decide = (
    id: string,
    action: 'APPROVE' | 'RETURN' | 'REJECT' | 'CANCEL' = 'APPROVE',
    actor = f.checker,
    key = randomUUID(),
    version = 1,
  ) =>
    actions.record(actor, id, key, {
      action,
      expectedVersion: version,
      comment: 'Pengujian sintetis',
    });
  const settings = async () =>
    (
      await sql`SELECT to_jsonb(s) value FROM company_settings s WHERE company_id=${f.company} ORDER BY id`.execute(
        f.db,
      )
    ).rows;
  const snapshot = async () => ({
    settings: await settings(),
    rows: (
      await sql<{
        kind: string;
        id: string;
        value: unknown;
      }>`SELECT 'request' kind,id,to_jsonb(r) value FROM approval_requests r WHERE company_id=${f.company} UNION ALL SELECT 'action',id,to_jsonb(a) FROM approval_actions a WHERE company_id=${f.company} UNION ALL SELECT 'audit',id,to_jsonb(a) FROM audit_logs a WHERE company_id=${f.company} UNION ALL SELECT 'outbox',id,to_jsonb(o) FROM outbox_events o WHERE company_id=${f.company} UNION ALL SELECT 'idempotency',id,to_jsonb(i) FROM idempotency_keys i WHERE company_id=${f.company} ORDER BY kind,id`.execute(
        f.db,
      )
    ).rows,
  });
  const anonymous = () =>
    app.inject({
      method: 'GET',
      url: '/api/v1/public/site',
      headers: { 'x-tbpsr-routed-host': f.host },
      remoteAddress: '127.0.0.1',
    });
  const assertDenialOnly = async (
    before: Awaited<ReturnType<typeof snapshot>>,
    action: string,
    count = 1,
  ) => {
    const after = await snapshot(),
      ids = new Set(before.rows.map((row) => row.id)),
      added = after.rows.filter((row) => !ids.has(row.id));
    expect(added).toHaveLength(count);
    for (const row of added) {
      expect(row.kind).toBe('audit');
      expect(row.value).toMatchObject({ action, company_id: f.company });
    }
    expect({ ...after, rows: after.rows.filter((row) => ids.has(row.id)) }).toEqual(before);
  };
  it('PUB-APR-001/002/004/006 HTTP 201 frozen, anonymous lama sampai checker final, replay setelah terminal satu efek', async () => {
    await policy();
    const old = await settings(),
      before = await anonymous(),
      input = await body(),
      key = randomUUID();
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/requests',
      headers: { ...headers(), 'idempotency-key': key, 'if-match': '"v1"' },
      payload: input,
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    const receipt = response.json<{ data: ApprovalRequestCreated }>().data;
    expect(receipt).toMatchObject({
      subject_type: 'public_site',
      subject_id: f.company,
      scope_type: 'COMPANY',
      subject_version_no: 1,
      status: 'PENDING',
    });
    expect(await settings()).toEqual(old);
    expect((await anonymous()).json<{ data: unknown }>().data).toEqual(
      before.json<{ data: unknown }>().data,
    );
    const read = await app.inject({
      method: 'GET',
      url: '/api/v1/approval-requests/' + receipt.id,
      headers: headers(f.checker),
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.body).toContain('Situs setelah persetujuan');
    expect(read.body).not.toMatch(
      /PRIVATE_|minimum_price|baseline_sha256|dependency_sha256|maker_user_id/,
    );
    const approved = await decide(receipt.id);
    expect(approved.approval.status).toBe('APPROVED');
    expect((await anonymous()).body).toContain('Situs setelah persetujuan Data contoh');
    const after = await snapshot();
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/requests',
      headers: { ...headers(), 'idempotency-key': key },
      payload: input,
    });
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json<{ data: ApprovalRequestCreated }>().data).toEqual(receipt);
    expect(await snapshot()).toEqual(after);
    const history = (
      await sql<{
        count: string;
      }>`SELECT count(*)::text count FROM company_settings WHERE company_id=${f.company} AND setting_key='public_site.profile'`.execute(
        f.db,
      )
    ).rows[0];
    expect(history?.count).toBe('2');
  });
  it('PUB-APR-004/005 UNPUBLISH menunggu lalu anonymous tertutup', async () => {
    await policy('public.site.unpublish');
    const old = await settings(),
      r = await create('UNPUBLISH');
    expect((await anonymous()).statusCode).toBe(200);
    expect(await settings()).toEqual(old);
    await decide(r.receipt.id);
    expect((await anonymous()).statusCode).toBe(404);
  });
  it('PUB-APR-003 policy snapshot tetap sah sesudah policy/step diubah dan dinonaktifkan', async () => {
    const id = await policy(),
      r = await create();
    const frozen = (
      await sql`SELECT policy_snapshot_json,proposed_payload_json FROM approval_requests WHERE id=${r.receipt.id}`.execute(
        f.db,
      )
    ).rows;
    await sql`UPDATE approval_policies SET active=false,version_no=version_no+1 WHERE id=${id}`.execute(
      f.db,
    );
    await sql`UPDATE approval_policy_steps SET approver_role_id=${f.role},version_no=version_no+1 WHERE approval_policy_id=${id}`.execute(
      f.db,
    );
    expect((await decide(r.receipt.id)).approval.status).toBe('APPROVED');
    expect(
      (
        await sql`SELECT policy_snapshot_json,proposed_payload_json FROM approval_requests WHERE id=${r.receipt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toEqual(frozen);
  });
  it('PUB-APR-003 maker yang juga checker tidak dapat menyetujui diri', async () => {
    await policy('public.site.publish', f.role);
    const r = await create(),
      before = await snapshot();
    await expect(decide(r.receipt.id, 'APPROVE', f.actor)).rejects.toMatchObject({ status: 403 });
    await assertDenialOnly(before, 'approval.action.denied');
  });
  it.each(['absent', 'overlap', 'null-role', 'self-step', 'unsupported-condition'])(
    'PUB-APR-003 policy %s fail closed tanpa writes',
    async (kind) => {
      if (kind !== 'absent') {
        const id = await policy('public.site.publish', kind === 'null-role' ? null : f.checkerRole);
        if (kind === 'overlap') await policy('public.site.publish', f.checkerRole, null);
        if (kind === 'self-step')
          await sql`UPDATE approval_policy_steps SET allow_self_approval=true WHERE approval_policy_id=${id}`.execute(
            f.db,
          );
        if (kind === 'unsupported-condition')
          await sql`UPDATE approval_policies SET condition_json='{"amount":1}' WHERE id=${id}`.execute(
            f.db,
          );
      }
      const before = await snapshot();
      await expect(create()).rejects.toMatchObject({ status: 409 });
      expect(await snapshot()).toEqual(before);
    },
  );
  it('PUB-APR-001 input ketat, OCC wajib/mismatch/v0, izin dan tenant HTTP ditolak', async () => {
    await policy();
    const input = await body(),
      before = await snapshot();
    for (const payload of [
      { ...input, approved: true },
      { ...input, action: 'UNPUBLISH' },
      { ...input, expected_version: undefined },
      { ...input, expected_version: 0 },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/publication/site/requests',
        headers: { ...headers(), 'idempotency-key': randomUUID() },
        payload,
      });
      expect([409, 422]).toContain(response.statusCode);
    }
    const mismatch = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/requests',
      headers: { ...headers(), 'idempotency-key': randomUUID(), 'if-match': '"v2"' },
      payload: input,
    });
    expect(mismatch.statusCode).toBe(422);
    const denied = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/requests',
      headers: { ...headers(f.checker), 'idempotency-key': randomUUID() },
      payload: input,
    });
    expect(denied.statusCode).toBe(403);
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/publication/site/requests',
      headers: { ...headers(), 'x-company-id': randomUUID(), 'idempotency-key': randomUUID() },
      payload: input,
    });
    expect(foreign.statusCode).toBe(403);
    await assertDenialOnly(before, 'security.authorization.denied', 2);
  });
  it.each([
    'maker-permission',
    'maker-inactive',
    'checker-permission',
    'checker-role',
    'checker-scope',
    'checker-expired',
    'maker-scope-deny',
  ])('PUB-APR-003 fresh %s menolak aktivasi tanpa efek', async (kind) => {
    await policy();
    const r = await create();
    if (kind === 'maker-permission' || kind === 'checker-permission')
      await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${kind === 'maker-permission' ? f.role : f.checkerRole} AND permission_id=(SELECT id FROM permissions WHERE code=${kind === 'maker-permission' ? 'public.site.publish' : 'approval.action.create'})`.execute(
        f.db,
      );
    if (kind === 'maker-inactive')
      await sql`UPDATE users SET active=false WHERE id=${f.actor.userId}`.execute(f.db);
    if (kind === 'checker-role')
      await sql`UPDATE user_roles SET effective_to=now()-interval '1 second' WHERE company_id=${f.company} AND user_id=${f.checker.userId}`.execute(
        f.db,
      );
    if (kind === 'checker-scope')
      await sql`UPDATE user_scopes SET scope_type='BRANCH',scope_id=${f.branch} WHERE company_id=${f.company} AND user_id=${f.checker.userId} AND scope_type='COMPANY'`.execute(
        f.db,
      );
    if (kind === 'maker-scope-deny')
      await sql`UPDATE user_scopes SET effect='DENY' WHERE company_id=${f.company} AND user_id=${f.actor.userId} AND scope_type='COMPANY'`.execute(
        f.db,
      );
    if (kind === 'checker-expired')
      await sql`UPDATE user_sessions SET idle_expires_at=now()-interval '1 second' WHERE id=${f.checker.sessionId}`.execute(
        f.db,
      );
    const before = await snapshot();
    await expect(decide(r.receipt.id)).rejects.toMatchObject({
      status: kind === 'checker-expired' ? 401 : 403,
    });
    if (kind === 'checker-expired') expect(await snapshot()).toEqual(before);
    else await assertDenialOnly(before, 'approval.action.denied');
  });
  it.each([
    'root',
    'setting-version',
    'setting-value',
    'host',
    'branch',
    'product',
    'sku',
    'category',
    'locked',
    'future',
  ])('PUB-APR-002 perubahan material %s membutuhkan pengajuan baru', async (kind) => {
    await policy();
    const r = await create();
    if (kind === 'root' || kind === 'setting-version')
      await sql`UPDATE company_settings SET version_no=version_no+1 WHERE company_id=${f.company} AND setting_key=${kind === 'root' ? 'public_site.publication' : 'public_site.hero'}`.execute(
        f.db,
      );
    if (kind === 'setting-value')
      await sql`UPDATE company_settings SET value_json=jsonb_set(value_json,'{title}','"Konten berbeda"') WHERE company_id=${f.company} AND setting_key='public_site.hero'`.execute(
        f.db,
      );
    if (kind === 'host')
      await sql`UPDATE company_hostnames SET verification_status='REVOKED' WHERE id=${f.hostnameId}`.execute(
        f.db,
      );
    if (kind === 'branch')
      await sql`UPDATE branches SET name='Nama berubah' WHERE id=${f.branch}`.execute(f.db);
    if (kind === 'product')
      await sql`UPDATE products SET public_name='Nama berubah',version_no=version_no+1 WHERE id=${f.product.id}`.execute(
        f.db,
      );
    if (kind === 'sku')
      await sql`UPDATE product_skus SET sales_enabled=false,version_no=version_no+1 WHERE id=${f.sku.id}`.execute(
        f.db,
      );
    if (kind === 'category')
      await sql`UPDATE categories SET active=false,version_no=version_no+1 WHERE id=${f.product.category_id}`.execute(
        f.db,
      );
    if (kind === 'locked')
      await sql`UPDATE company_settings SET locked=true WHERE id=${f.publicationId}`.execute(f.db);
    if (kind === 'future')
      await sql`UPDATE company_settings SET effective_from=now()+interval '1 day' WHERE id=${f.publicationId}`.execute(
        f.db,
      );
    const before = await snapshot();
    await expect(decide(r.receipt.id)).rejects.toMatchObject({
      status: kind === 'sku' || kind === 'category' ? 422 : 409,
    });
    expect(await snapshot()).toEqual(before);
  });
  it.each(['RETURN', 'REJECT', 'CANCEL'] as const)(
    'PUB-APR-005 %s tidak mengaktifkan situs',
    async (action) => {
      await policy();
      const r = await create(),
        old = await settings();
      const result = await decide(r.receipt.id, action, f.checker);
      expect(result.approval.status).toBe(
        { RETURN: 'RETURNED', REJECT: 'REJECTED', CANCEL: 'CANCELLED' }[action],
      );
      expect(await settings()).toEqual(old);
    },
  );
  it('PUB-APR-005 expiry materialized tanpa approval action atau setting write', async () => {
    const id = await policy();
    await sql`UPDATE approval_policies SET expires_after_minutes=1 WHERE id=${id}`.execute(f.db);
    const r = await create(),
      old = await settings();
    vi.spyOn(
      actions as unknown as { databaseTime: () => Promise<Date> },
      'databaseTime',
    ).mockResolvedValue(new Date(Date.now() + 120000));
    await expect(decide(r.receipt.id)).rejects.toMatchObject({ status: 409 });
    expect(await settings()).toEqual(old);
    expect(
      (await sql`SELECT status FROM approval_requests WHERE id=${r.receipt.id}`.execute(f.db))
        .rows[0],
    ).toEqual({ status: 'EXPIRED' });
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.receipt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toEqual([]);
  });
  it.each(['audit', 'outbox'] as const)(
    'PUB-APR-004 kegagalan %s rollback settings/action/status/idempotency',
    async (target) => {
      await policy();
      const r = await create(),
        before = await snapshot();
      if (target === 'audit')
        vi.spyOn(app.get(AuditService), 'append').mockRejectedValueOnce(
          new Error('Fault sintetis audit'),
        );
      else
        vi.spyOn(app.get(OutboxService), 'append').mockRejectedValueOnce(
          new Error('Fault sintetis outbox'),
        );
      await expect(decide(r.receipt.id)).rejects.toThrow('Fault sintetis');
      expect(await snapshot()).toEqual(before);
    },
  );
  it('PUB-APR-006 action replay, concurrency dan beda payload satu efek', async () => {
    await policy();
    const r = await create(),
      key = randomUUID(),
      command = { action: 'APPROVE' as const, expectedVersion: 1 };
    const results = await Promise.all([
      actions.record(f.checker, r.receipt.id, key, command),
      actions.record(f.checker, r.receipt.id, key, command),
    ]);
    expect(results[0]).toEqual(results[1]);
    const after = await snapshot();
    expect(await actions.record(f.checker, r.receipt.id, key, command)).toEqual(results[0]);
    expect(await snapshot()).toEqual(after);
    await expect(
      requests.create(
        f.actor,
        r.key,
        1,
        siteApprovalRequest.parse({
          ...r.input,
          candidate: {
            ...(r.input.action === 'PUBLISH' ? r.input.candidate : {}),
            profile: { name: 'Berbeda' },
          },
        }),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await snapshot()).toEqual(after);
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.receipt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
  });
  it('PUB-APR-006 create concurrent retry receipt sama; request baru terbuka ditolak', async () => {
    await policy();
    const input = siteApprovalRequest.parse(await body()),
      key = randomUUID();
    const receipts = await Promise.all([
      requests.create(f.actor, key, 1, input),
      requests.create(f.actor, key, 1, input),
    ]);
    expect(receipts[0]).toEqual(receipts[1]);
    const before = await snapshot();
    await expect(requests.create(f.actor, randomUUID(), 1, input)).rejects.toMatchObject({
      status: 409,
    });
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-APR-007 direct 200 tetap sah tanpa policy, tetapi policy menutup bypass', async () => {
    const input = siteApprovalRequest.parse(await body());
    if (input.action !== 'PUBLISH') throw Error('Fixture');
    const direct = await site.command(
      f.actor,
      randomUUID(),
      1,
      input.expected_setting_versions,
      true,
      input.candidate,
    );
    expect(direct.enabled).toBe(true);
    await policy();
    const next = siteApprovalRequest.parse(await body());
    if (next.action !== 'PUBLISH') throw Error('Fixture');
    const before = await snapshot();
    await expect(
      site.command(
        f.actor,
        randomUUID(),
        next.expected_version!,
        next.expected_setting_versions,
        true,
        next.candidate,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-APR-003 branch DENY berlaku bagi checker walaupun subject COMPANY', async () => {
    await sql`UPDATE company_settings SET value_json=value_json||${JSON.stringify({ branch_ids: [f.branch] })}::jsonb WHERE id=${f.pricePolicyId}`.execute(
      f.db,
    );
    await policy();
    const input = siteApprovalRequest.parse(await body());
    if (input.action !== 'PUBLISH') throw Error('Fixture');
    input.candidate.price_policy.branch_ids = [f.branch];
    const r = await requests.create(f.actor, randomUUID(), 1, input);
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${f.checker.userId},'BRANCH',${f.branch},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    const before = await snapshot();
    await expect(decide(r.id)).rejects.toMatchObject({ status: 403 });
    await assertDenialOnly(before, 'approval.action.denied');
  });
  it('PUB-APR-003 sesi maker berakhir tidak menghapus izin akun pada proposal yang sah', async () => {
    await policy();
    const r = await create();
    await sql`UPDATE user_sessions SET idle_expires_at=now()-interval '1 second' WHERE id=${f.actor.sessionId}`.execute(
      f.db,
    );
    expect((await decide(r.receipt.id)).approval.status).toBe('APPROVED');
  });
  it('PUB-APR-005 checker historis tidak dapat membaca proposal dengan role lain', async () => {
    const id = await policy(),
      first = await create();
    await decide(first.receipt.id, 'RETURN');
    await sql`UPDATE approval_policy_steps SET approver_role_id=${f.role},version_no=version_no+1 WHERE approval_policy_id=${id}`.execute(
      f.db,
    );
    const second = await create();
    const read = (requestId: string) =>
      app.inject({
        method: 'GET',
        url: '/api/v1/approval-requests/' + requestId,
        headers: headers(f.checker),
      });
    expect((await read(first.receipt.id)).statusCode).toBe(200);
    const hidden = await read(second.receipt.id);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).not.toContain('Situs setelah persetujuan');
  });
  it('PUB-APR-004 kegagalan request outbox rollback request/audit/dua receipt', async () => {
    await policy();
    const before = await snapshot();
    vi.spyOn(app.get(OutboxService), 'append').mockRejectedValueOnce(
      new Error('Fault sintetis request'),
    );
    await expect(create()).rejects.toThrow('Fault sintetis request');
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-APR-006 receipt tetap 201 setelah master berubah, izin pemohon tetap wajib', async () => {
    await policy();
    const r = await create();
    await decide(r.receipt.id);
    await sql`UPDATE products SET active=false,version_no=version_no+1 WHERE id=${f.product.id}`.execute(
      f.db,
    );
    const before = await snapshot();
    expect(await requests.create(f.actor, r.key, 1, r.input)).toEqual(r.receipt);
    expect(await snapshot()).toEqual(before);
    await sql`UPDATE role_permissions SET effect='DENY' WHERE company_id=${f.company} AND role_id=${f.role} AND permission_id=(SELECT id FROM permissions WHERE code='public.site.publish')`.execute(
      f.db,
    );
    const denied = await snapshot();
    await expect(requests.create(f.actor, r.key, 1, r.input)).rejects.toMatchObject({
      status: 403,
    });
    expect(await snapshot()).toEqual(denied);
  });
  it('PUB-APR-004 dua checker: keputusan pertama belum aktif dan final saja mengubah situs', async () => {
    const id = await policy();
    await sql`UPDATE approval_policy_steps SET min_approvals=2,version_no=version_no+1 WHERE approval_policy_id=${id}`.execute(
      f.db,
    );
    await sql`INSERT INTO user_roles(company_id,user_id,role_id,effective_from,created_by) VALUES(${f.company},${f.branchOnly.userId},${f.checkerRole},now()-interval '1 day',${f.actor.userId})`.execute(
      f.db,
    );
    const r = await create(),
      old = await settings(),
      first = await decide(r.receipt.id);
    expect(first.approval.status).toBe('IN_REVIEW');
    expect(await settings()).toEqual(old);
    expect(
      (await decide(r.receipt.id, 'APPROVE', f.branchOnly, randomUUID(), 2)).approval.status,
    ).toBe('APPROVED');
    expect((await anonymous()).body).toContain('Situs setelah persetujuan');
  });
  it.each(['RETURN', 'REJECT'] as const)(
    'PUB-APR-009 root stale %s menutup tanpa aktivasi; supersedes baru sah dan dapat disetujui',
    async (action) => {
      await policy();
      const r = await create();
      await sql`UPDATE company_settings SET version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
        f.db,
      );
      const old = await settings(),
        key = randomUUID(),
        result = await decide(r.receipt.id, action, f.checker, key);
      expect(result.approval.status).toBe(action === 'RETURN' ? 'RETURNED' : 'REJECTED');
      expect(await settings()).toEqual(old);
      const before = await snapshot();
      expect(await decide(r.receipt.id, action, f.checker, key)).toEqual(result);
      expect(await snapshot()).toEqual(before);
      const audit = (
        await sql<{
          after_json: unknown;
        }>`SELECT after_json FROM audit_logs WHERE entity_id=${r.receipt.id} AND action=${action === 'RETURN' ? 'approval.action.returned' : 'approval.action.rejected'}`.execute(
          f.db,
        )
      ).rows;
      expect(audit[0]?.after_json).toMatchObject({
        stale_subject_closed: true,
        frozen_subject_version_no: 1,
        current_subject_version_no: 2,
        reason_code: action === 'RETURN' ? 'STALE_SUBJECT_RETURNED' : 'STALE_SUBJECT_REJECTED',
      });
      const next = siteApprovalRequest.parse({
        ...(await body()),
        supersedes_approval_request_id: r.receipt.id,
      });
      const receipt = await requests.create(f.actor, randomUUID(), 2, next);
      expect(receipt.supersedes_approval_request_id).toBe(r.receipt.id);
      expect((await decide(receipt.id)).approval.status).toBe('APPROVED');
    },
  );
  it.each([
    'maker',
    'wrong-role',
    'scope-deny',
    'request-version',
    'missing-reason',
    'approve',
    'cancel',
  ])('PUB-APR-009 stale %s tetap ditolak', async (kind) => {
    await policy('public.site.publish', kind === 'maker' ? f.role : f.checkerRole);
    const r = await create();
    await sql`UPDATE company_settings SET version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
      f.db,
    );
    if (kind === 'scope-deny')
      await sql`UPDATE user_scopes SET effect='DENY' WHERE company_id=${f.company} AND user_id=${f.checker.userId} AND scope_type='COMPANY'`.execute(
        f.db,
      );
    const before = await snapshot(),
      actor = kind === 'maker' ? f.actor : kind === 'wrong-role' ? f.branchOnly : f.checker;
    await expect(
      actions.record(actor, r.receipt.id, randomUUID(), {
        action: kind === 'approve' ? 'APPROVE' : kind === 'cancel' ? 'CANCEL' : 'RETURN',
        expectedVersion: kind === 'request-version' ? 2 : 1,
        comment: kind === 'missing-reason' ? ' ' : 'Alasan sintetis',
      }),
    ).rejects.toMatchObject({
      status: ['maker', 'wrong-role', 'scope-deny'].includes(kind)
        ? 403
        : kind === 'missing-reason'
          ? 422
          : 409,
    });
    if (['maker', 'wrong-role', 'scope-deny'].includes(kind))
      await assertDenialOnly(before, 'approval.action.denied');
    else expect(await snapshot()).toEqual(before);
  });
  it.each(['audit', 'outbox'] as const)(
    'PUB-APR-009 fault %s membatalkan penutupan stale',
    async (target) => {
      await policy();
      const r = await create();
      await sql`UPDATE company_settings SET version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
        f.db,
      );
      const before = await snapshot();
      if (target === 'audit')
        vi.spyOn(app.get(AuditService), 'append').mockRejectedValueOnce(
          new Error('Fault penutupan sintetis'),
        );
      else
        vi.spyOn(app.get(OutboxService), 'append').mockRejectedValueOnce(
          new Error('Fault penutupan sintetis'),
        );
      await expect(decide(r.receipt.id, 'RETURN')).rejects.toThrow('Fault penutupan sintetis');
      expect(await snapshot()).toEqual(before);
    },
  );
  it('PUB-APR-009 expiry stale tetap EXPIRED sebelum capability RETURN', async () => {
    const id = await policy();
    await sql`UPDATE approval_policies SET expires_after_minutes=1 WHERE id=${id}`.execute(f.db);
    const r = await create();
    await sql`UPDATE company_settings SET version_no=version_no+1 WHERE id=${f.publicationId}`.execute(
      f.db,
    );
    const old = await settings();
    vi.spyOn(
      actions as unknown as { databaseTime: () => Promise<Date> },
      'databaseTime',
    ).mockResolvedValue(new Date(Date.now() + 120000));
    await expect(decide(r.receipt.id, 'RETURN')).rejects.toMatchObject({ status: 409 });
    expect(await settings()).toEqual(old);
    expect(
      (await sql`SELECT status FROM approval_requests WHERE id=${r.receipt.id}`.execute(f.db))
        .rows[0],
    ).toEqual({ status: 'EXPIRED' });
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.receipt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toEqual([]);
  });
  it('PUB-APR-009 domain harga tetap menolak RETURN subject stale tanpa capability', async () => {
    await f.policy();
    const list = await f.service.save(f.actor, randomUUID(), f.listInput()),
      item = await f.service.save(
        f.actor,
        randomUUID(),
        f.itemInput(),
        undefined,
        undefined,
        list.id,
      ),
      r = await f.propose(item),
      read = f.adapter.readSubject.bind(f.adapter);
    // The canonical price draft cannot be edited while pending; simulate a stale adapter read at the engine boundary.
    vi.spyOn(f.adapter, 'readSubject').mockImplementation(async (trx, input) => {
      const subject = await read(trx, input);
      return subject ? { ...subject, versionNo: subject.versionNo + 1 } : null;
    });
    const before = await snapshot();
    await expect(
      f.actions.record(f.checker, r.id, randomUUID(), {
        action: 'RETURN',
        expectedVersion: 1,
        comment: 'Alasan sintetis',
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-APR-002 timestamp default null sesuai read existing', async () => {
    await sql`UPDATE company_settings SET value_json='{"enabled":true}' WHERE id=${f.publicationId}`.execute(
      f.db,
    );
    await policy();
    expect((await create()).receipt.status).toBe('PENDING');
  });
  it('PUB-APR-004 race RETURN dan request supersedes tidak deadlock atau mengaktifkan setting', async () => {
    await policy();
    const r = await create(),
      input = siteApprovalRequest.parse({
        ...(await body()),
        supersedes_approval_request_id: r.receipt.id,
      }),
      old = await settings();
    const [returned, replacement] = await Promise.allSettled([
      decide(r.receipt.id, 'RETURN'),
      requests.create(f.actor, randomUUID(), 1, input),
    ]);
    expect(returned.status).toBe('fulfilled');
    if (replacement.status === 'rejected')
      expect(replacement.reason as unknown).toMatchObject({ code: 'STATE_CONFLICT' });
    else expect(replacement.value.supersedes_approval_request_id).toBe(r.receipt.id);
    expect(await settings()).toEqual(old);
  });
  it('PUB-APR-004 race final APPROVE dan supersedes pending tidak deadlock; hanya satu aktivasi', async () => {
    await policy();
    const r = await create(),
      input = siteApprovalRequest.parse({
        ...(await body()),
        supersedes_approval_request_id: r.receipt.id,
      });
    const [approval, replacement] = await Promise.allSettled([
      decide(r.receipt.id),
      requests.create(f.actor, randomUUID(), 1, input),
    ]);
    expect(approval.status).toBe('fulfilled');
    expect(replacement.status).toBe('rejected');
    if (replacement.status === 'rejected')
      expect(replacement.reason as unknown).toMatchObject({ status: 409 });
    expect(
      (
        await sql`SELECT id FROM approval_actions WHERE approval_request_id=${r.receipt.id}`.execute(
          f.db,
        )
      ).rows,
    ).toHaveLength(1);
    expect((await anonymous()).body).toContain('Situs setelah persetujuan');
  });
  it('PUB-APR-007 perubahan price/attachment/promo/analytics tetap tertutup tanpa writes', async () => {
    await policy();
    const input = await body(),
      before = await snapshot();
    for (const changes of [
      { price_policy: { mode: 'HIDDEN' } },
      { profile: { name: 'Contoh', logo_attachment_id: randomUUID() } },
      { promotion: { headline: 'Promo' } },
      { analytics: { enabled: true } },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/publication/site/requests',
        headers: { ...headers(), 'idempotency-key': randomUUID() },
        payload: { ...input, candidate: { ...input.candidate, ...changes } },
      });
      expect([409, 422]).toContain(response.statusCode);
    }
    expect(await snapshot()).toEqual(before);
  });
  it('PUB-APR-008 browser maker/checker/publik, drift dan review responsif', async () => {
    await policy();
    await policy('public.site.unpublish');
    await siteApprovalBrowser(f);
  }, 240000);
});
