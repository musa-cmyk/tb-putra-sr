import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Driver,
  type DatabaseConnection,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import type { ApiConfig } from '@tbpsr/config';
import { ContextService } from '../../src/modules/organization-context/context.service.js';
import { MasterAdminService } from '../../src/modules/identity-access/master-admin.service.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';

vi.mock('@tbpsr/security', async () => {
  const original = await vi.importActual<typeof import('@tbpsr/security')>('@tbpsr/security');
  return {
    ...original,
    signAccessToken: vi.fn(() => {
      throw new Error('TOKEN_GENERATION_FORBIDDEN_IN_SOURCE_TEST');
    }),
  };
});
const id = (n: number) => `b9000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const branch = id(5),
  warehouse = id(6),
  counter = id(7),
  policy = id(8);
const kinds = ['BRANCH', 'WAREHOUSE', 'COUNTER'] as const;
type Kind = (typeof kinds)[number];
type Mode = 'create' | 'update' | 'context';
const tables = { BRANCH: 'branches', WAREHOUSE: 'warehouses', COUNTER: 'counters' } as const;
const targets = { BRANCH: branch, WAREHOUSE: warehouse, COUNTER: counter };
const firstWrite = new Error('FIRST_PRODUCT_WRITE_BOUNDARY');
const busy = () => Object.assign(new Error('SCRIPTED_RESOURCE_BUSY'), { code: '55P03' });
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  events: string[] = [];
  race = true;
  active = true;
  actorActive = true;
  actorBusy = false;
  targetBusy = false;
  scopeAllowed = true;
  revokeScopeAtTarget = false;
  replay = false;
  kind: Kind = 'COUNTER';
  policyVersion = 1;
  sessionVersion = 1;
  sessionEpoch = 1;
  targetHeld = false;
  actorHeld = false;
  writeHadTarget = false;
  writeHadActor = false;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
  }
  async commitTransaction() {
    this.events.push('COMMIT');
    this.targetHeld = false;
    this.actorHeld = false;
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    this.targetHeld = false;
    this.actorHeld = false;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql;
    let rows: unknown[] = [];
    if (s.includes('FROM user_sessions'))
      rows = [
        {
          version_no: this.sessionVersion,
          security_epoch: this.sessionEpoch,
          mfa_level: 'NONE',
          idle_expires_at: new Date('2030-01-01T00:00:00Z'),
          selected_branch_id: null,
          selected_warehouse_id: null,
          selected_counter_id: null,
        },
      ];
    else if (s.includes('FROM approval_policies'))
      rows = [
        {
          id: policy,
          scope_type: this.kind,
          scope_id: targets[this.kind],
          version_no: this.policyVersion,
        },
      ];
    else if (s.includes('FROM users')) {
      this.events.push('ACTOR_LOCK');
      if (this.actorBusy) throw busy();
      if (this.actorActive) {
        rows = [{ id: actor.userId }];
        this.actorHeld = true;
      }
    } else if (s.includes('LEFT JOIN branches')) {
      rows = [{ valid: this.active }];
      if (this.race) this.active = false;
    } else if (
      Object.values(tables).some((t) => s.includes(`FROM "${t}"`) || s.includes(`FROM ${t} `))
    ) {
      this.events.push('TARGET_READ');
      const locking = s.includes('FOR SHARE');
      if (locking) {
        if (this.targetBusy) throw busy();
        if (this.race) this.active = false;
        if (this.active) {
          rows = [{ valid: true, id: targets[this.kind] }];
          this.targetHeld = true;
          this.events.push('TARGET_LOCK');
        }
        if (this.revokeScopeAtTarget) this.scopeAllowed = false;
      } else {
        rows = [{ valid: this.active }];
        if (this.race) this.active = false;
      }
    } else if (s.includes('FROM companies')) rows = [{ valid: true }];
    else if (/^(INSERT|UPDATE|DELETE)\b/u.test(s.trim())) {
      this.writes.push(q);
      this.writeHadTarget = this.targetHeld;
      this.writeHadActor = this.actorHeld;
      this.events.push('FIRST_WRITE');
      throw firstWrite;
    } else throw new Error('Unsupported scripted query: ' + s.slice(0, 100));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const b = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createDriver: () => b,
        createAdapter: () => new PostgresAdapter(),
        createQueryCompiler: () => new PostgresQueryCompiler(),
        createIntrospector: (k) => new PostgresIntrospector(k),
      },
    });
  databases.push(db);
  const idem = {
    requestHash: (v: unknown) => JSON.stringify(v),
    claim: vi.fn(async () => ({
      id: id(9),
      replay: b.replay,
      responseJson: { id: policy, source: 'SYNTHETIC_ORIGINAL_RECEIPT' },
    })),
  } as unknown as IdempotencyService;
  const access = new AccessPolicyService(db as Database);
  const scopes = vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: b.scopeAllowed ? ('ALLOW' as const) : ('DENY' as const),
    },
  ]);
  const admin = new MasterAdminService(
    db as Database,
    {} as AuditService,
    idem,
    {} as OutboxService,
  );
  const context = new ContextService(
    db as Database,
    {} as ApiConfig,
    access,
    {} as AuditService,
    idem,
    {} as OutboxService,
  );
  const run = (mode: Mode, kind: Kind = 'COUNTER') => {
    b.kind = kind;
    if (mode === 'context')
      return context.select(actor, 'original-context-intent', 1, {
        company_id: actor.companyId,
        branch_id: branch,
        ...(kind !== 'BRANCH' ? { warehouse_id: warehouse } : {}),
        ...(kind === 'COUNTER' ? { counter_id: counter } : {}),
      });
    const input = {
      module: 'inventory',
      action_code: 'inventory.transfer.approve',
      scope_type: kind,
      scope_id: targets[kind],
      condition_json: {},
      effective_from: '2026-11-05T00:00:00.000Z',
    };
    return mode === 'create'
      ? admin.createApprovalPolicy(actor, 'original-policy-intent', input)
      : admin.updateApprovalPolicy(actor, 'original-policy-intent', policy, 1, input);
  };
  return { b, run, scopes, admin, context };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('AUTH-06 / AC-GEN-004/008 / AC-ADM-01-02/04 organization references, fake SQL boundary', () => {
  for (const mode of ['create', 'update', 'context'] as const) {
    it.each(kinds)(
      `repro: ${mode} cannot reference a %s that changed during validation`,
      async (kind) => {
        const f = fixture();
        await expect(f.run(mode, kind)).rejects.toMatchObject({
          status: mode === 'context' ? 403 : 404,
          code: mode === 'context' ? 'AUTH_CONTEXT_INVALID' : 'RESOURCE_NOT_FOUND',
        });
        expect(f.b.writes).toHaveLength(0);
        expect(f.b.events.at(-1)).toBe('ROLLBACK');
      },
    );
  }
  it.each(['create', 'update', 'context'] as const)(
    '%s holds actor and active tenant references before its first modeled write',
    async (mode) => {
      const f = fixture();
      f.b.race = false;
      await expect(f.run(mode)).rejects.toBe(firstWrite);
      expect(f.b.writeHadTarget).toBe(true);
      expect(f.b.writeHadActor).toBe(true);
      expect(f.b.events.indexOf('ACTOR_LOCK')).toBeLessThan(f.b.events.indexOf('TARGET_LOCK'));
      expect(f.b.events.indexOf('TARGET_LOCK')).toBeLessThan(f.b.events.indexOf('FIRST_WRITE'));
      const actorQuery = f.b.queries.find((q) => q.sql.includes('FROM users'))!;
      expect(actorQuery.sql).toContain('FOR KEY SHARE NOWAIT');
      expect(actorQuery.parameters).toContain(actor.companyId);
      expect(actorQuery.parameters).toContain(actor.userId);
      const refs = f.b.queries.filter((q) => q.sql.includes('FOR SHARE'));
      expect(refs).toHaveLength(mode === 'context' ? 3 : 1);
      for (const q of refs) {
        expect(q.sql).toContain('NOWAIT');
        expect(q.sql).toContain('active=true AND deleted_at IS NULL');
        expect(q.parameters).toContain(actor.companyId);
      }
      if (mode === 'context') {
        expect(refs.map((q) => q.parameters)).toEqual([
          [branch, actor.companyId],
          [warehouse, actor.companyId, branch],
          [counter, actor.companyId, branch, warehouse],
        ]);
        expect(refs[1]!.sql).toContain('AND branch_id=');
        expect(refs[2]!.sql).toContain('AND default_warehouse_id=');
      } else expect(refs[0]!.parameters).toEqual([counter, actor.companyId]);
      expect(f.b.writes).toHaveLength(1);
      expect(f.b.actorHeld).toBe(false);
      expect(f.b.targetHeld).toBe(false);
    },
  );
  it.each(['create', 'update', 'context'] as const)(
    '%s fails fast when the actor row is already held by another operation',
    async (mode) => {
      const f = fixture();
      f.b.race = false;
      f.b.actorBusy = true;
      await expect(f.run(mode)).rejects.toMatchObject({
        status: 409,
        code: 'STATE_CONFLICT',
        retryable: false,
      });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events.filter((x) => x === 'ACTOR_LOCK')).toHaveLength(1);
      expect(f.b.events).not.toContain('TARGET_READ');
    },
  );
  it.each(['create', 'update', 'context'] as const)(
    '%s fails fast on a locked organization target, without retry or mutation',
    async (mode) => {
      const f = fixture();
      f.b.race = false;
      f.b.targetBusy = true;
      await expect(f.run(mode)).rejects.toMatchObject({
        status: 409,
        code: 'STATE_CONFLICT',
        retryable: false,
      });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events.filter((x) => x === 'TARGET_READ')).toHaveLength(1);
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    },
  );
  it('checks current context authority again in the locked-session transaction', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.revokeScopeAtTarget = true;
    await expect(f.run('context')).rejects.toMatchObject({
      status: 403,
      code: 'AUTH_CONTEXT_INVALID',
    });
    expect(f.scopes).toHaveBeenCalledTimes(2);
    expect(f.scopes.mock.calls[1]).toHaveLength(2);
    expect(f.b.writes).toHaveLength(0);
  });
  it('withholds context when the locked session epoch no longer matches the authenticated actor', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.sessionEpoch = 2;
    await expect(f.run('context')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SESSION_REVOKED',
    });
    expect(f.b.writes).toHaveLength(0);
  });
  it.each(['update', 'context'] as const)(
    'keeps %s OCC rejection ahead of organization writes',
    async (mode) => {
      const f = fixture();
      f.b.race = false;
      f.b.policyVersion = 2;
      f.b.sessionVersion = 2;
      await expect(f.run(mode)).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it.each(['create', 'update'] as const)(
    'preserves original %s idempotency receipt without new locks or writes',
    async (mode) => {
      const f = fixture();
      f.b.replay = true;
      await expect(f.run(mode)).resolves.toEqual({
        id: policy,
        source: 'SYNTHETIC_ORIGINAL_RECEIPT',
      });
      expect(f.b.queries).toHaveLength(0);
      expect(f.b.writes).toHaveLength(0);
    },
  );
  it('rejects a cross-company requested context before its transaction', async () => {
    const f = fixture();
    await expect(
      f.context.select(actor, 'same-intent', 1, { company_id: id(99), branch_id: branch }),
    ).rejects.toMatchObject({ status: 403, code: 'AUTH_CONTEXT_INVALID' });
    expect(f.b.queries).toHaveLength(0);
    expect(f.b.writes).toHaveLength(0);
  });
  it.each([{ warehouse_id: warehouse }, { branch_id: branch, counter_id: counter }])(
    'preserves missing-parent rejection for $warehouse_id/$counter_id',
    async (input) => {
      const f = fixture();
      f.b.race = false;
      await expect(
        f.context.select(actor, 'original-context-intent', 1, {
          company_id: actor.companyId,
          ...input,
        }),
      ).rejects.toMatchObject({ status: 403, code: 'AUTH_CONTEXT_INVALID' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.events).not.toContain('TARGET_READ');
    },
  );
});
