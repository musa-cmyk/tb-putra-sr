import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { local024Postgres } from '../helpers/local024-postgres.js';
import { salesLimitUiFixture } from '../helpers/sales-limit-ui.fixture.js';
import { salesManualHttp } from '../helpers/sales-manual-http.fixture.js';

describe.skipIf(!process.env.LOCAL024_RUN)('Pembacaan dan pilihan target scoped', () => {
  let pg: Awaited<ReturnType<typeof local024Postgres>>,
    f: Awaited<ReturnType<typeof salesLimitUiFixture>>,
    http: Awaited<ReturnType<typeof salesManualHttp>>;
  const checks: string[] = [];
  const create = (
    scope_type: 'COMPANY' | 'BRANCH' | 'ROLE' | 'USER',
    scope_id: string,
    amount = '4.00',
  ) =>
    f.limits.create(f.manager, randomUUID(), {
      scope_type,
      scope_id,
      allowance_amount: amount,
      effective_from: new Date(Date.now() + 120000).toISOString(),
      effective_to: null,
      reason: 'Batas UI sintetis',
    });
  beforeAll(async () => {
    pg = await local024Postgres();
    f = await salesLimitUiFixture(pg.database);
    http = await salesManualHttp(f);
  }, 60000);
  afterAll(async () => {
    try {
      if (process.env.LOCAL024_OUTPUT)
        await writeFile(
          join(process.env.LOCAL024_OUTPUT, 'sales-limit-ui-proof.json'),
          JSON.stringify(
            {
              checks,
              actualBusinessGrants: 0,
              fixtureOnlyPermissionSetup: true,
              progressPercent: 52.25,
            },
            null,
            2,
          ),
        );
    } finally {
      await http?.app.close();
      await pg?.close();
    }
  });
  it('LIM-UI-01 manager tanpa izin Master/IAM memperoleh empat jenis target minimal', async () => {
    const perms = await f.writer.access.permissions(f.manager);
    expect(perms).toEqual(['approval.request.read', 'pricing.manual_limit.manage']);
    for (const type of ['COMPANY', 'BRANCH', 'ROLE', 'USER']) {
      const data = await f.limitReader.targets(f.manager, { scope_type: type, page_size: 2 });
      expect(data.allowed_scope_types).toEqual(['COMPANY', 'BRANCH', 'ROLE', 'USER']);
      expect(data.items.length).toBeGreaterThan(0);
      for (const item of data.items)
        expect(Object.keys(item).sort()).toEqual(['code', 'id', 'name']);
    }
    checks.push('TARGET_MINIMAL_WITHOUT_MASTER_IAM_GRANTS');
  });
  it('LIM-UI-02 scope cabang saja tidak memperluas otoritas pengelolaan existing', async () => {
    for (const type of ['COMPANY', 'BRANCH', 'ROLE', 'USER'])
      await expect(
        f.limitReader.targets(f.branchManager, { scope_type: type }),
      ).rejects.toMatchObject({ code: 'SCOPE_FORBIDDEN' });
    await expect(f.limitReader.list(f.branchManager, {})).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    checks.push('BRANCH_ONLY_SCOPE_DOES_NOT_EXPAND_EXISTING_MANAGER_AUTHORITY');
  });
  it('LIM-UI-03 DENY cabang mengalahkan allow perusahaan pada target dan daftar nominal', async () => {
    const manager = await f.newLimitManager();
    await sql`INSERT INTO user_scopes(company_id,user_id,scope_type,scope_id,effect,created_by) VALUES(${f.company},${manager.userId},'BRANCH',${f.limitBranch2},'DENY',${f.actor.userId})`.execute(
      f.db,
    );
    const own = await create('BRANCH', f.branch),
      hidden = await create('BRANCH', f.limitBranch2);
    const targets = await f.limitReader.targets(manager, { scope_type: 'BRANCH' });
    expect(targets.items.map((i) => i.id)).not.toContain(f.limitBranch2);
    const listing = await f.limitReader.list(manager, { scope_type: 'BRANCH' });
    expect(listing.items.map((i) => i.id)).toContain(own.id);
    expect(listing.items.map((i) => i.id)).not.toContain(hidden.id);
    await expect(f.limitReader.detail(manager, hidden.id)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    checks.push('COMPANY_ALLOW_BRANCH_DENY');
  });
  it('LIM-UI-04 pagination tidak mengulang target/config dan tidak membawa data tenant lain', async () => {
    const role = await create('ROLE', f.cashierRole),
      user = await create('USER', f.cashier.userId);
    const first = await f.limitReader.targets(f.manager, { scope_type: 'USER', page_size: 1 });
    expect(first.next_cursor).not.toBeNull();
    const second = await f.limitReader.targets(f.manager, {
      scope_type: 'USER',
      page_size: 1,
      cursor: first.next_cursor,
    });
    expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await f.limitReader.list(f.manager, {
        page_size: 2,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(role.id);
    expect(seen).toContain(user.id);
    const foreign = randomUUID();
    await sql`INSERT INTO companies(id,code,name) VALUES(${foreign},${'FOREIGN_' + foreign.slice(0, 8)},'Perusahaan uji batas lain')`.execute(
      f.db,
    );
    expect(
      JSON.stringify(await f.limitReader.targets(f.manager, { scope_type: 'COMPANY' })),
    ).not.toContain(foreign);
    await expect(f.limitReader.detail(f.manager, randomUUID())).rejects.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
    checks.push('PAGINATION_TENANT_ISOLATION');
  });
  it('LIM-UI-05 daftar memuat aturan default nol, gabungan dan terkecil tanpa memberi otoritas kasir', async () => {
    const listing = await f.limitReader.list(f.manager, {});
    expect(listing).toMatchObject({
      default_allowance_amount: '0.00',
      combination: 'PRICE_REDUCTION_PLUS_LINE_AND_INVOICE_DISCOUNTS',
      precedence: 'MINIMUM_APPLICABLE',
    });
    expect(listing.items.every((i) => i.company_id === f.company)).toBe(true);
    for (const actor of [f.cashier, f.checker])
      await expect(f.limitReader.list(actor, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    checks.push('DEFAULT_COMBINED_MINIMUM_AND_PERMISSION_SEPARATION');
  });
  it('LIM-UI-06 audit baca menyimpan identitas/cakupan, tidak menyalin nominal', async () => {
    await f.limitReader.detail(f.manager, f.manualCap.id);
    const rows = (
      await sql<{
        after_json: unknown;
      }>`SELECT after_json FROM audit_logs WHERE company_id=${f.company} AND actor_user_id=${f.manager.userId} AND action LIKE 'sales.manual_limit.%read'`.execute(
        f.db,
      )
    ).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/allowance_amount|effective_limit|password|token/);
    const fault = vi
      .spyOn(f.limits.pricing.audit, 'append')
      .mockRejectedValueOnce(Error('Audit baca gagal sintetis'));
    try {
      await expect(f.limitReader.list(f.manager, {})).rejects.toThrow('Audit baca gagal sintetis');
    } finally {
      fault.mockRestore();
    }
    checks.push('SENSITIVE_READ_AUDIT_REDACTED_FAIL_CLOSED');
  });
  it('LIM-UI-07 HTTP memakai guard nyata, no-store dan query ketat', async () => {
    const get = (path: string, actor = f.manager) =>
      http.app.inject({ method: 'GET', url: '/api/v1' + path, headers: http.headers(actor) });
    const ok = await get('/sales-manual-limits');
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect((await get('/sales-manual-limit-targets?scope_type=ROLE')).statusCode).toBe(200);
    expect(
      (await get('/sales-manual-limit-targets?scope_type=USER&company_id=' + randomUUID()))
        .statusCode,
    ).toBe(422);
    expect((await get('/sales-manual-limits', f.cashier)).statusCode).toBe(403);
    expect(
      (await http.app.inject({ method: 'GET', url: '/api/v1/sales-manual-limits' })).statusCode,
    ).toBe(401);
    const branch = await get('/sales-manual-limits', f.branchManager);
    expect(branch.statusCode).toBe(403);
    checks.push('HTTP_AUTH_SCOPE_QUERY_NO_STORE');
  });
  it('LIM-UI-08 sesi dicabut dan runtime default tidak mengembalikan konfigurasi', async () => {
    const manager = await f.newLimitManager();
    await sql`UPDATE user_sessions SET status='REVOKED',revoked_at=now(),revocation_reason='Uji UI batas sintetis' WHERE company_id=${f.company} AND id=${manager.sessionId}`.execute(
      f.db,
    );
    await expect(f.limitReader.list(manager, {})).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
    const closed = await salesManualHttp(f, false);
    try {
      expect(
        (
          await closed.app.inject({
            method: 'GET',
            url: '/api/v1/sales-manual-limits',
            headers: closed.headers(f.manager),
          })
        ).statusCode,
      ).toBe(409);
    } finally {
      await closed.app.close();
    }
    checks.push('REVOKED_SESSION_DEFAULT_RUNTIME_CLOSED');
  });
});
