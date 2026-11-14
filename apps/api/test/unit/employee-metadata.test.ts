import { readFile } from 'node:fs/promises';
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
import type { FastifyReply } from 'fastify';
import { AppError, type AuthenticatedRequest } from '../../src/common/contracts.js';
import { REQUIRED_PERMISSION, REQUIRE_COMPANY_HEADER } from '../../src/common/decorators.js';
import {
  EmployeeService,
  employeeMetadataSchema,
} from '../../src/modules/employees/employee.service.js';
import { EmployeeController } from '../../src/modules/employees/employee.controller.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';

const id = (n: number) => `ef000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-metadata',
};
const initial = () => ({
  id: id(4),
  employee_no: 'E-OLD',
  full_name: 'Old synthetic',
  phone: null as string | null,
  job_title: 'Old title',
  branch_id: id(5),
  version_no: 1,
  active: true,
  employment_status: 'SYNTHETIC_UNCHANGED',
});
const input = {
  employee_no: 'E-NEW',
  full_name: 'New synthetic',
  phone: 'synthetic-contact',
  job_title: 'New title',
  expected_version: 1,
};
class MemoryDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  row = initial();
  before = initial();
  active = true;
  permission = true;
  visible = true;
  policy = false;
  duplicate = false;
  zeroUpdate = false;
  failCommit = false;
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'BRANCH',
      scope_id: id(99),
      effect: 'DENY',
    },
  ];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, _s: TransactionSettings) {
    this.before = { ...this.row };
    this.events.push('begin');
  }
  async commitTransaction() {
    if (this.failCommit) throw new Error('synthetic commit failure');
    this.events.push('commit');
  }
  async rollbackTransaction() {
    this.row = { ...this.before };
    this.events.push('rollback');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[] = [];
    if (q.sql.includes('FROM user_sessions s'))
      rows = this.active ? [{ captured_at: new Date('2026-11-02T00:00:00Z') }] : [];
    else if (q.sql.includes('bool_or'))
      rows = this.permission
        ? [{ code: 'admin.employee.update', has_allow: true, has_deny: false }]
        : [];
    else if (q.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (q.sql.includes('FROM employees r') && q.sql.includes('FOR UPDATE OF r'))
      rows = this.visible ? [{ ...this.row }] : [];
    else if (q.sql.includes('FROM approval_policies p')) rows = this.policy ? [{ id: id(8) }] : [];
    else if (q.sql.startsWith('UPDATE employees')) {
      if (this.duplicate)
        throw Object.assign(new Error('private duplicate detail'), {
          code: '23505',
          constraint: 'employees_number_uq',
        });
      if (!this.zeroUpdate) {
        this.row = {
          ...this.row,
          employee_no: String(q.parameters[0]),
          full_name: String(q.parameters[1]),
          phone: q.parameters[2] as string | null,
          job_title: q.parameters[3] as string | null,
          version_no: this.row.version_no + 1,
        };
        rows = [
          { id: this.row.id, employee_no: this.row.employee_no, version_no: this.row.version_no },
        ];
      }
    } else throw new Error('Unexpected query in synthetic driver');
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming in fixture');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function setup() {
  const driver = new MemoryDriver(),
    db = new Kysely<DatabaseSchema>({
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
  const a = vi.spyOn(audit, 'append').mockResolvedValue(id(90)),
    o = vi.spyOn(outbox, 'append').mockResolvedValue(id(91));
  const claim = vi.spyOn(idem, 'claim').mockResolvedValue({ id: id(92), replay: false }),
    complete = vi.spyOn(idem, 'complete').mockResolvedValue();
  return {
    driver,
    service: new EmployeeService(db, new AccessPolicyService(db), audit, outbox, idem),
    a,
    o,
    claim,
    complete,
  };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});

describe('Locked employee PATCH metadata / OCC and original intent (synthetic)', () => {
  it('requires the four explicit metadata values and rejects authority, status, NUL and version overrides', () => {
    expect(
      employeeMetadataSchema.parse({ ...input, employee_no: '  E-NEW  ', phone: '' }),
    ).toMatchObject({ employee_no: 'E-NEW', phone: null });
    for (const field of [
      'branch_id',
      'active',
      'employment_status',
      'user_id',
      'roles',
      'password',
    ])
      expect(employeeMetadataSchema.safeParse({ ...input, [field]: 'blocked' }).success).toBe(
        false,
      );
    for (const value of [
      { ...input, phone: undefined },
      { ...input, full_name: 'bad\0name' },
      { ...input, expected_version: 2147483647 },
    ])
      expect(employeeMetadataSchema.safeParse(value).success).toBe(false);
  });
  it('locks current authority and resource, changes only metadata/version and commits redacted effects together', async () => {
    const h = setup();
    const result = await h.service.updateMetadata(actor, id(4).toUpperCase(), 'key', 1, input);
    expect(result).toEqual({ id: id(4), employee_no: 'E-NEW', version_no: 2 });
    expect(h.driver.row).toMatchObject({
      employee_no: input.employee_no,
      full_name: input.full_name,
      phone: input.phone,
      job_title: input.job_title,
      branch_id: id(5),
      active: true,
      employment_status: 'SYNTHETIC_UNCHANGED',
      version_no: 2,
    });
    expect(h.driver.events).toEqual(['begin', 'commit']);
    expect(h.driver.queries.some((q) => q.sql.includes('FOR UPDATE OF s,u'))).toBe(true);
    const scoped = h.driver.queries.find((q) => q.sql.includes('FOR UPDATE OF r'))!;
    expect(scoped.sql).toContain('AND NOT');
    expect(scoped.parameters).toEqual(expect.arrayContaining([actor.companyId, id(4), id(99)]));
    const update = h.driver.queries.find((q) => q.sql.startsWith('UPDATE employees'))!;
    expect(update.sql).toContain('version_no=version_no+1');
    expect(update.parameters).toEqual(
      expect.arrayContaining([actor.companyId, actor.userId, id(4), 1]),
    );
    expect(update.sql.split('WHERE')[0]).not.toMatch(
      /\b(?:branch_id|active|employment_status|user_id|role|credential)\s*=/,
    );
    for (const call of [
      h.a.mock.calls[0]?.[1],
      h.o.mock.calls[0]?.[1],
      h.complete.mock.calls[0]?.[1],
    ])
      for (const secret of [input.full_name, input.phone, input.job_title])
        expect(JSON.stringify(call)).not.toContain(secret);
    expect(h.complete.mock.calls[0]?.[1]).toMatchObject({
      responseCode: 200,
      responseJson: result,
      resourceType: 'employee',
      resourceId: id(4),
    });
  });
  it('withholds stale/zero-row updates and duplicate numbers without exposing another profile', async () => {
    const h = setup();
    h.driver.row.version_no = 2;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    expect(h.driver.queries.some((q) => q.sql.startsWith('UPDATE employees'))).toBe(false);
    h.driver.row.version_no = 1;
    h.driver.zeroUpdate = true;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
    });
    h.driver.zeroUpdate = false;
    h.driver.duplicate = true;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 409,
      message: 'Employee number is unavailable',
    });
    expect(h.driver.row.employee_no).toBe('E-OLD');
  });
  it('checks current session/permission and scoped visibility before claiming or exposing a receipt', async () => {
    const h = setup();
    h.driver.active = false;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 401,
    });
    h.driver.active = true;
    h.driver.permission = false;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 403,
    });
    h.driver.permission = true;
    h.driver.visible = false;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 404,
    });
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.driver.row).toEqual(initial());
  });
  it('replays an exact original receipt even after a newer version, but rejects corruption, changed payload and lost scope', async () => {
    const h = setup();
    const receipt = await h.service.updateMetadata(actor, id(4), 'key', 1, input);
    h.driver.row.version_no = 3;
    h.driver.row.full_name = 'Other synthetic change';
    h.driver.policy = true;
    h.claim.mockResolvedValue({
      id: id(92),
      replay: true,
      resourceType: 'employee',
      resourceId: id(4),
      responseJson: receipt,
    });
    expect(await h.service.updateMetadata(actor, id(4), 'key', 1, input)).toEqual(receipt);
    expect(h.driver.row.version_no).toBe(3);
    expect(h.complete).toHaveBeenCalledTimes(1);
    h.claim.mockResolvedValue({
      id: id(92),
      replay: true,
      resourceType: 'employee',
      resourceId: id(4),
      responseJson: { ...receipt, employee_no: 'OTHER' },
    });
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 503,
    });
    h.claim.mockRejectedValue(new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Intent differs'));
    await expect(
      h.service.updateMetadata(actor, id(4), 'key', 1, { ...input, full_name: 'Changed' }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    h.driver.visible = false;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('holds any matching approval policy without manufacturing approval or updating protected fields', async () => {
    const h = setup();
    h.driver.policy = true;
    await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toMatchObject({
      ruleCode: 'APPROVAL_REQUIRED',
    });
    expect(h.driver.row).toEqual(initial());
    expect(h.a).not.toHaveBeenCalled();
    expect(h.complete).not.toHaveBeenCalled();
  });
  it('withholds response and rolls back the model for audit/outbox/receipt/commit failure', async () => {
    for (const stage of ['audit', 'outbox', 'receipt', 'commit']) {
      const h = setup();
      if (stage === 'audit') h.a.mockRejectedValue(new Error('synthetic audit'));
      if (stage === 'outbox') h.o.mockRejectedValue(new Error('synthetic outbox'));
      if (stage === 'receipt') h.complete.mockRejectedValue(new Error('synthetic receipt'));
      if (stage === 'commit') h.driver.failCommit = true;
      await expect(h.service.updateMetadata(actor, id(4), 'key', 1, input)).rejects.toThrow(
        /synthetic/,
      );
      expect(h.driver.row).toEqual(initial());
      expect(h.driver.events.at(-1)).toBe('rollback');
    }
  });
  it('requires a strong matching If-Match and retains controller permission and no-store/ETag binding', async () => {
    const h = setup(),
      controller = new EmployeeController(h.service);
    const headers = new Map<string, string>();
    const reply = {
      header: (k: string, v: string) => {
        headers.set(k, v);
        return reply;
      },
    } as unknown as FastifyReply;
    const request = (match: unknown) =>
      ({ actor, id: 'synthetic-request', headers: { 'if-match': match } }) as AuthenticatedRequest;
    for (const value of [undefined, 'W/"v1"', 'v1', '"v0"'])
      await expect(
        controller.update(request(value), id(4), 'key', input, reply),
      ).rejects.toBeDefined();
    await expect(
      controller.update(request('"v1"'), id(4), 'key', { ...input, expected_version: 2 }, reply),
    ).rejects.toMatchObject({ status: 422 });
    const result = await controller.update(request('"v1"'), id(4), 'key', input, reply);
    expect(result.data.version_no).toBe(2);
    expect(headers.get('ETag')).toBe('"v2"');
    expect(headers.get('Cache-Control')).toBe('no-store');
    expect(Reflect.getMetadata(REQUIRED_PERMISSION, EmployeeController.prototype.update)).toBe(
      'admin.employee.update',
    );
    expect(Reflect.getMetadata(REQUIRE_COMPANY_HEADER, EmployeeController)).toBe(true);
  });
  it('adds only the locked update catalog definition, with no role/user/scope/PG grant', async () => {
    const raw = await readFile(
      new URL(
        '../../../../packages/database/migrations/000050_employee_metadata_permission.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const sql = raw.replace(/--[^\r\n]*/g, '');
    expect(sql).toContain("'admin.employee.update','admin.employee','update'");
    expect(sql).toContain('ON CONFLICT (code) DO NOTHING');
    expect(sql).toContain("ERRCODE='23514'");
    expect(sql).not.toMatch(
      /\b(?:role_permissions|user_roles|user_scopes|GRANT|REVOKE|UPDATE permissions|DELETE)\b/i,
    );
  });
});
