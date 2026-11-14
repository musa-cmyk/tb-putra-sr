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
import { revokeAffectedUserSessions } from '../../../../packages/database/src/session-revocation.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IamAdministrationService } from '../../src/modules/identity-access/iam-administration.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';

// Test the changed source rather than the existing built workspace package.
// Only this import boundary is rebound; the revocation implementation itself is real source.
const binding = vi.hoisted(() => ({ stale: undefined as (() => Promise<string[]>) | undefined }));
vi.mock('../../src/modules/authentication/session-revocation.js', async () => {
  const source = await import('../../../../packages/database/src/session-revocation.js');
  return {
    get revokeAffectedUserSessions() {
      return binding.stale ?? source.revokeAffectedUserSessions;
    },
  };
});

const id = (n: number) => `b8000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const user = id(5),
  target = id(6),
  branch = id(7),
  warehouse = id(8);
const kinds = ['BRANCH', 'WAREHOUSE', 'COUNTER'] as const;
type Kind = (typeof kinds)[number];
const tables = { BRANCH: 'branches', WAREHOUSE: 'warehouses', COUNTER: 'counters' } as const;
const firstWrite = new Error('FIRST_SCOPE_WRITE_BOUNDARY'),
  readError = new Error('SYNTHETIC_TARGET_READ_FAILURE');

// Statement/compiler boundary only. A lock-wait outcome is scripted, not PostgreSQL concurrency.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  writes: CompiledQuery[] = [];
  events: string[] = [];
  race = true;
  active = true;
  companyMatches = true;
  scopeAllowed = true;
  failTarget = false;
  replay = false;
  held = false;
  insertHadTargetLock = false;
  targetReads = 0;
  continueAfterInsert = false;
  assignmentPresent = false;
  sessionError: Error & { code: string } = Object.assign(new Error('SYNTHETIC_SESSION_LOCK_BUSY'), {
    code: '55P03',
  });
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
    this.held = false;
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.held = false;
    this.assignmentPresent = false;
    this.events.push('ROLLBACK');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql;
    let rows: unknown[] = [];
    if (s.includes('pg_advisory_xact_lock')) this.events.push('CONTINUITY_LOCK');
    else if (s.includes('SELECT id FROM users')) rows = [{ id: user }];
    else if (Object.values(tables).some((table) => s.includes(`FROM "${table}"`))) {
      this.targetReads++;
      this.events.push('TARGET_READ');
      if (this.failTarget) throw readError;
      const locking = s.includes('FOR SHARE');
      if (locking) {
        // Deactivation already owns/finishes the target row before our shared read resumes.
        if (this.race) this.active = false;
        if (this.active && this.companyMatches) {
          rows = [{ valid: true }];
          this.held = true;
          this.events.push('TARGET_SHARED_LOCK');
        }
      } else {
        const valid = this.active && this.companyMatches;
        rows = [{ valid }];
        // The old nonlocking EXISTS snapshot may be stale before assignment reaches INSERT.
        if (this.race) this.active = false;
      }
    } else if (s.includes('AS usable_admins')) rows = [{ usable_admins: 1 }];
    else if (s.includes('FROM user_sessions')) {
      if (this.continueAfterInsert) {
        if (!s.includes('NOWAIT')) throw new Error('UNSAFE_BLOCKING_SESSION_LOCK');
        throw this.sessionError;
      }
    } else if (s.includes("SELECT 'USER'::text AS source"))
      rows = [
        {
          source: 'USER',
          source_id: actor.userId,
          scope_type: 'COMPANY',
          scope_id: actor.companyId,
          effect: this.scopeAllowed ? 'ALLOW' : 'DENY',
        },
      ];
    else if (s.includes('SELECT branch_id FROM warehouses'))
      rows = this.active ? [{ branch_id: branch }] : [];
    else if (s.includes('SELECT branch_id, default_warehouse_id FROM counters'))
      rows = this.active ? [{ branch_id: branch, default_warehouse_id: warehouse }] : [];
    else if (s.includes('INSERT INTO user_scopes')) {
      this.writes.push(q);
      this.insertHadTargetLock = this.held;
      this.events.push('FIRST_WRITE');
      this.assignmentPresent = true;
      if (!this.continueAfterInsert) throw firstWrite;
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
  const access = new AccessPolicyService(db as Database);
  const claims: unknown[] = [];
  const idempotency = {
    requestHash: (value: unknown) => JSON.stringify(value),
    claim: vi.fn(async (_trx: unknown, input: unknown) => {
      claims.push(input);
      return {
        id: id(9),
        replay: b.replay,
        responseJson: { scope_key: 'SYNTHETIC_ORIGINAL_RECEIPT' },
      };
    }),
  } as unknown as IdempotencyService;
  const service = new IamAdministrationService(
    db as Database,
    access,
    {} as AuditService,
    idempotency,
    {} as OutboxService,
  );
  return {
    b,
    db,
    claims,
    run: (kind: Kind, effect: 'ALLOW' | 'DENY' = 'ALLOW') =>
      service.assignScope(actor, user, 'synthetic-original-intent', {
        scope_type: kind,
        scope_id: target,
        effect,
      }),
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  binding.stale = undefined;
  vi.restoreAllMocks();
});
describe('IAM-06 / AC-GEN-004 / AC-ADM-01-02/04 organization reference, synthetic boundary', () => {
  it.each(kinds)(
    'repro: %s cannot add a scope after the target is deactivated during validation',
    async (kind) => {
      const f = fixture();
      await expect(f.run(kind)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
      expect(f.b.writes).toHaveLength(0);
      expect(f.b.targetReads).toBe(1);
      expect(f.b.events).toContain('ROLLBACK');
    },
  );
  it.each(kinds)(
    '%s holds the active tenant target until the first modeled write, with original intent unchanged',
    async (kind) => {
      const f = fixture();
      f.b.race = false;
      await expect(f.run(kind, 'DENY')).rejects.toBe(firstWrite);
      const q = f.b.queries.find((q) => q.sql.includes(`FROM "${tables[kind]}"`))!;
      expect(q.sql).toContain('FOR SHARE');
      expect(q.sql).not.toContain('SELECT EXISTS');
      expect(q.sql).toContain('active=true AND deleted_at IS NULL');
      expect(q.parameters).toEqual([target, actor.companyId]);
      expect(f.b.insertHadTargetLock).toBe(true);
      expect(f.b.held).toBe(false);
      expect(f.b.events.indexOf('TARGET_SHARED_LOCK')).toBeLessThan(
        f.b.events.indexOf('FIRST_WRITE'),
      );
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
      expect(f.b.writes).toHaveLength(1);
      expect(f.b.writes[0]!.parameters).toEqual([
        actor.companyId,
        user,
        kind,
        target,
        'DENY',
        actor.userId,
      ]);
      expect(f.claims).toEqual([
        expect.objectContaining({
          companyId: actor.companyId,
          actorId: actor.userId,
          scope: 'IAM-06',
          key: 'synthetic-original-intent',
          requestHash: JSON.stringify({
            userId: user,
            scope_type: kind,
            scope_id: target,
            effect: 'DENY',
          }),
        }),
      ]);
    },
  );
  it.each(kinds)('%s keeps another-company or unavailable target hidden', async (kind) => {
    const f = fixture();
    f.b.race = false;
    f.b.companyMatches = false;
    await expect(f.run(kind)).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
    expect(f.b.writes).toHaveLength(0);
  });
  it('preserves explicit DENY in the actor authority after the target lock', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.scopeAllowed = false;
    await expect(f.run('WAREHOUSE')).rejects.toMatchObject({
      status: 403,
      code: 'SCOPE_FORBIDDEN',
    });
    expect(f.b.writes).toHaveLength(0);
    expect(f.b.held).toBe(false);
  });
  it('propagates target read failure without retry, assignment, or defaulting to a valid target', async () => {
    const f = fixture();
    f.b.failTarget = true;
    await expect(f.run('COUNTER')).rejects.toBe(readError);
    expect(f.b.targetReads).toBe(1);
    expect(f.b.writes).toHaveLength(0);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
  it('keeps the original idempotent receipt free of new target reads or assignment', async () => {
    const f = fixture();
    f.b.replay = true;
    await expect(f.run('BRANCH')).resolves.toEqual({ scope_key: 'SYNTHETIC_ORIGINAL_RECEIPT' });
    expect(f.b.targetReads).toBe(0);
    expect(f.b.writes).toHaveLength(0);
  });
  it('aborts the modeled assignment on session contention without waiting behind a deactivation session', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.continueAfterInsert = true;
    await expect(f.run('COUNTER')).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      retryable: false,
    });
    const queries = f.b.queries.filter((q) => q.sql.includes('FROM user_sessions'));
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toContain('FOR UPDATE NOWAIT');
    expect(queries[0]!.parameters).toEqual([actor.companyId, user]);
    expect(f.b.insertHadTargetLock).toBe(true);
    expect(f.b.assignmentPresent).toBe(false);
    expect(f.b.held).toBe(false);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
    expect(f.b.writes).toHaveLength(1); // Only the modeled INSERT; no commit or audit success.
  });
  it('does not hide unrelated session-read failures or commit a partial modeled assignment', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.continueAfterInsert = true;
    f.b.sessionError = Object.assign(new Error('SYNTHETIC_DATABASE_FAILURE'), { code: 'XX000' });
    await expect(f.run('BRANCH')).rejects.toBe(f.b.sessionError);
    expect(f.b.assignmentPresent).toBe(false);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
  it('preserves the shared revocation helper default WAIT behavior for other callers', async () => {
    const f = fixture();
    await expect(
      f.db
        .transaction()
        .execute((trx) =>
          revokeAffectedUserSessions(
            trx,
            { append: vi.fn() },
            { append: vi.fn() },
            { actor, userId: user, reason: 'SYNTHETIC_OTHER_CALLER' },
          ),
        ),
    ).resolves.toEqual([]);
    expect(f.b.queries).toHaveLength(1);
    expect(f.b.queries[0]!.sql).toContain('FOR UPDATE');
    expect(f.b.queries[0]!.sql).not.toContain('NOWAIT');
    expect(f.b.queries[0]!.parameters).toEqual([actor.companyId, user]);
    expect(f.b.writes).toHaveLength(0);
  });
  it('withholds assignment when a stale helper has no NOWAIT capability, without invoking it', async () => {
    const f = fixture();
    f.b.race = false;
    f.b.continueAfterInsert = true;
    const stale = vi.fn(async () => [] as string[]);
    binding.stale = stale;
    await expect(f.run('WAREHOUSE')).rejects.toMatchObject({
      status: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(stale).not.toHaveBeenCalled();
    expect(f.b.assignmentPresent).toBe(false);
    expect(f.b.queries.filter((q) => q.sql.includes('FROM user_sessions'))).toHaveLength(0);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
});
