import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
  type TransactionSettings,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import { AppError } from '../../src/common/contracts.js';
import { readFile } from 'node:fs/promises';
import {
  EmployeeService,
  employeeCreateSchema,
} from '../../src/modules/employees/employee.service.js';

const id = (n: number) => `ed000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-employee',
};
const input = {
  employee_no: 'E-SYNTHETIC',
  full_name: 'Synthetic Person',
  employment_status: 'SYNTHETIC_STATUS',
  branch_id: id(4),
  phone: 'synthetic-phone',
  job_title: 'Synthetic role',
};
const record = (n = 1) => ({
  id: id(20 + n),
  employee_no: `E-${n}`,
  full_name: `Synthetic ${n}`,
  employment_status: 'SYNTHETIC_STATUS',
  branch_id: id(4),
  branch_code: 'BR-S',
  branch_name: 'Synthetic branch',
  phone: null,
  job_title: null,
  active: true,
  version_no: 1,
});
class MemoryDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  settings: TransactionSettings | undefined;
  events: string[] = [];
  active = true;
  permission = true;
  branch = true;
  visible = true;
  policy = false;
  duplicate = false;
  failCommit = false;
  rows = [record(), record(2)];
  created: unknown[] = [];
  private before: unknown[] = [];
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, s: TransactionSettings) {
    this.settings = s;
    this.before = [...this.created];
    this.events.push('begin');
  }
  async commitTransaction() {
    if (this.failCommit) throw new Error('synthetic commit failure');
    this.events.push('commit');
  }
  async rollbackTransaction() {
    this.created = [...this.before];
    this.events.push('rollback');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[] = [];
    if (q.sql.startsWith('SET TRANSACTION')) rows = [];
    else if (q.sql.includes('FROM user_sessions s'))
      rows = this.active ? [{ captured_at: new Date('2026-11-02T00:00:00Z') }] : [];
    else if (q.sql.includes('bool_or'))
      rows = this.permission
        ? ['admin.employee.read', 'admin.employee.create'].map((code) => ({
            code,
            has_allow: true,
            has_deny: false,
          }))
        : [];
    else if (q.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (q.sql.includes('FROM branches WHERE')) rows = this.branch ? [{ id: id(4) }] : [];
    else if (q.sql.includes('FROM approval_policies p')) rows = this.policy ? [{ id: id(5) }] : [];
    else if (q.sql.includes('INSERT INTO employees')) {
      if (this.duplicate)
        throw Object.assign(new Error('private duplicate row details'), {
          code: '23505',
          constraint: 'employees_number_uq',
        });
      const result = { id: q.parameters[0], employee_no: q.parameters[2], version_no: 1 };
      this.created.push(result);
      rows = [result];
    } else if (q.sql.includes('SELECT r.id FROM employees r'))
      rows = this.visible ? [{ id: id(20) }] : [];
    else if (q.sql.includes('FROM employees r LEFT JOIN')) rows = this.rows;
    else throw new Error('Unexpected query in synthetic driver');
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming in fixture');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function setup() {
  const driver = new MemoryDriver();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (d) => new PostgresIntrospector(d),
    },
  });
  databases.push(db);
  const audit = new AuditService(),
    outbox = new OutboxService(),
    idem = new IdempotencyService();
  const appendAudit = vi.spyOn(audit, 'append').mockResolvedValue(id(90)),
    appendOutbox = vi.spyOn(outbox, 'append').mockResolvedValue(id(91));
  const claim = vi.spyOn(idem, 'claim').mockResolvedValue({ id: id(92), replay: false });
  const complete = vi.spyOn(idem, 'complete').mockResolvedValue();
  return {
    driver,
    service: new EmployeeService(db, new AccessPolicyService(db), audit, outbox, idem),
    claim,
    complete,
    appendAudit,
    appendOutbox,
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('ADM employee profile independent from login (synthetic driver)', () => {
  it('defines only the two locked employee catalog codes without assigning any authority', async () => {
    const raw = await readFile(
      new URL(
        '../../../../packages/database/migrations/000049_employee_profile_permissions.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const sql = raw.replace(/--[^\r\n]*/g, '');
    const values = sql.slice(sql.indexOf('VALUES'), sql.indexOf('ON CONFLICT'));
    expect([...values.matchAll(/'(admin\.employee\.[a-z]+)'/g)].map((m) => m[1])).toEqual([
      'admin.employee.read',
      'admin.employee.create',
    ]);
    expect(sql).toContain('ON CONFLICT (code) DO NOTHING');
    expect(sql).toContain("p.module IS DISTINCT FROM 'admin.employee'");
    expect(sql).toContain("ERRCODE='23514'");
    expect(sql).not.toMatch(
      /\b(?:role_permissions|user_roles|user_scopes|role_scopes|GRANT|REVOKE|UPDATE|DELETE)\b/i,
    );
  });
  it('accepts explicit profile fields only, with no invented employment enum, role or active input', () => {
    const parsed = employeeCreateSchema.parse({
      ...input,
      full_name: '  Synthetic Person  ',
      branch_id: input.branch_id.toUpperCase(),
    });
    expect(parsed.full_name).toBe(input.full_name);
    expect(parsed.branch_id).toBe(input.branch_id);
    expect(employeeCreateSchema.safeParse({ ...input, full_name: 'Bad\0Name' }).success).toBe(
      false,
    );
    expect(employeeCreateSchema.safeParse({ ...input, phone: 'Bad\0Phone' }).success).toBe(false);
    for (const key of [
      'user_id',
      'password',
      'roles',
      'active',
      'expected_version',
      'driver_assignment',
    ])
      expect(employeeCreateSchema.safeParse({ ...input, [key]: 'not-allowed' }).success).toBe(
        false,
      );
    expect(employeeCreateSchema.safeParse({ ...input, employment_status: undefined }).success).toBe(
      false,
    );
  });
  it('writes only the profile and safe metadata with receipt completion before a committed response', async () => {
    const { driver, service, claim, complete, appendAudit, appendOutbox } = setup();
    const result = await service.create(actor, 'synthetic-key', input);
    expect(result).toEqual({
      id: expect.any(String),
      employee_no: input.employee_no,
      version_no: 1,
    });
    expect(driver.created).toHaveLength(1);
    expect(driver.events).toEqual(['begin', 'commit']);
    expect(driver.queries.find((q) => q.sql.includes('FOR UPDATE OF s,u'))).toBeDefined();
    expect(driver.queries.find((q) => q.sql.includes('FROM branches WHERE'))?.sql).toContain(
      'FOR SHARE',
    );
    expect(
      driver.queries
        .filter((q) => /^\s*(?:INSERT INTO|UPDATE|DELETE FROM)\b/.test(q.sql))
        .every((q) => q.sql.includes('INSERT INTO employees')),
    ).toBe(true);
    expect(claim.mock.calls[0]?.[1]).toMatchObject({
      scope: 'admin.employee.create',
      actorId: actor.userId,
      key: 'synthetic-key',
    });
    expect(complete.mock.calls[0]?.[1]).toMatchObject({
      resourceType: 'employee',
      resourceId: result.id,
      responseCode: 201,
      responseJson: result,
    });
    for (const call of [
      appendAudit.mock.calls[0]?.[1],
      appendOutbox.mock.calls[0]?.[1],
      complete.mock.calls[0]?.[1],
    ]) {
      expect(JSON.stringify(call)).not.toContain(input.phone);
      expect(JSON.stringify(call)).not.toContain(input.full_name);
      expect(JSON.stringify(call)).not.toContain(input.employment_status);
    }
  });
  it('checks current session and permission before creating an idempotency claim', async () => {
    const { driver, service, claim } = setup();
    driver.active = false;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({ status: 401 });
    driver.active = true;
    driver.permission = false;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({ status: 403 });
    expect(claim).not.toHaveBeenCalled();
    expect(driver.created).toHaveLength(0);
  });
  it('enforces target DENY, unassigned company authority and an active same-company branch', async () => {
    const { driver, service } = setup();
    driver.scopes.push({
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'BRANCH',
      scope_id: input.branch_id.toUpperCase(),
      effect: 'DENY',
    });
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({
      code: 'SCOPE_FORBIDDEN',
    });
    driver.scopes = [
      {
        source: 'USER',
        source_id: actor.userId,
        scope_type: 'BRANCH',
        scope_id: input.branch_id,
        effect: 'ALLOW',
      },
    ];
    await expect(service.create(actor, 'key', { ...input, branch_id: null })).rejects.toMatchObject(
      { status: 403 },
    );
    driver.branch = false;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({ status: 404 });
    expect(driver.created).toHaveLength(0);
  });
  it('holds matching approval policy and maps duplicate numbers without hidden row details', async () => {
    const { driver, service } = setup();
    driver.policy = true;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({
      status: 409,
      ruleCode: 'APPROVAL_REQUIRED',
    });
    driver.policy = false;
    driver.duplicate = true;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'Employee number is unavailable',
    });
    expect(driver.created).toHaveLength(0);
  });
  it('returns the original receipt only after a current scoped resource check; changed intent is not a retry', async () => {
    const { driver, service, claim, complete } = setup();
    const result = await service.create(actor, 'key', input);
    claim.mockResolvedValue({
      id: id(92),
      replay: true,
      resourceType: 'employee',
      resourceId: result.id,
      responseJson: result,
    });
    expect(await service.create(actor, 'key', input)).toEqual(result);
    expect(driver.created).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
    const q = driver.queries.at(-1)!;
    expect(q.sql).toContain('AND NOT');
    expect(q.sql).toContain('FOR SHARE OF r');
    expect(q.parameters).toEqual(expect.arrayContaining([actor.companyId, result.id]));
    driver.visible = false;
    await expect(service.create(actor, 'key', input)).rejects.toMatchObject({ status: 404 });
    claim.mockRejectedValue(new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Intent differs'));
    await expect(
      service.create(actor, 'key', { ...input, full_name: 'Changed' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('withholds the result and rolls back the model for audit, outbox, receipt or commit failure', async () => {
    for (const target of ['audit', 'outbox', 'receipt', 'commit']) {
      const h = setup();
      if (target === 'audit') h.appendAudit.mockRejectedValue(new Error('synthetic audit failure'));
      if (target === 'outbox')
        h.appendOutbox.mockRejectedValue(new Error('synthetic outbox failure'));
      if (target === 'receipt')
        h.complete.mockRejectedValue(new Error('synthetic receipt failure'));
      if (target === 'commit') h.driver.failCommit = true;
      await expect(h.service.create(actor, 'key', input)).rejects.toThrow(/synthetic/);
      expect(h.driver.created).toHaveLength(0);
      expect(h.driver.events.at(-1)).toBe('rollback');
    }
  });
  it('reads a scoped directory/cursor and rejects changed authority/filter without exposing login fields', async () => {
    const { driver, service } = setup();
    const result = await service.read(actor, { limit: 1 });
    expect(result.items).toEqual([record()]);
    expect(result.next).toBeTypeOf('string');
    expect(driver.settings?.isolationLevel).toBe('repeatable read');
    expect(driver.queries.some((q) => q.sql === 'SET TRANSACTION READ ONLY')).toBe(true);
    expect(driver.queries.at(-1)?.sql).not.toMatch(/password|refresh|user_roles|employee_id/);
    await expect(
      service.read(actor, { limit: 1, cursor: result.next!, search: 'new' }),
    ).rejects.toMatchObject({ status: 422 });
    driver.rows = [];
    await expect(service.read(actor, { limit: 1 }, id(99))).rejects.toMatchObject({ status: 404 });
  });
});
