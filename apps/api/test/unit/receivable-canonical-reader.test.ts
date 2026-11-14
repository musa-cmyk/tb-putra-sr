import { afterEach, describe, expect, it } from 'vitest';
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
import type { ActorContext } from '../../src/common/contracts.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { ReceivableCanonicalReader } from '../../src/modules/receivables/receivable-canonical-reader.js';

const id = (n: number) => `c7000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const actor: ActorContext = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 4,
  requestId: 'synthetic-request',
};
const customer = id(4),
  invoice = id(5);
function row(n: number, delta: string, invoiceId: string | null = invoice) {
  return {
    id: id(100 + n),
    company_id: actor.companyId,
    customer_id: customer,
    posting_id: id(200 + n),
    sequence_no: 1,
    occurred_at: new Date('2026-10-20T00:00:00Z'),
    created_at: new Date('2026-10-21T00:00:00Z'),
    created_by: actor.userId,
    sales_invoice_id: invoiceId,
    payment_allocation_id: null,
    entry_type: 'SYNTHETIC_DELTA',
    amount_delta: delta,
    due_date: null,
    reference_type: 'SYNTHETIC_REFERENCE',
    reference_id: id(300 + n),
  };
}
type Step =
  | 'AUTHORIZATION'
  | 'PERMISSION'
  | 'SCOPES'
  | 'CUSTOMER'
  | 'CAPTURE_TIME'
  | 'ROWS'
  | 'TOTAL_CONTROL'
  | 'GROUP_CONTROL';
// Actual Kysely compiler/transaction executor; only the driver is synthetic. No pg/SQL engine or network.
class FakeDriver implements Driver, DatabaseConnection {
  events: string[] = [];
  queries: Array<{ step: Step; sql: string; parameters: readonly unknown[] }> = [];
  settings: TransactionSettings | undefined;
  responses: Record<Step, unknown[]> = {
    AUTHORIZATION: [{ id: actor.sessionId }],
    PERMISSION: [{ code: 'finance.receivable.read', has_allow: true, has_deny: false }],
    SCOPES: [
      {
        source: 'USER',
        source_id: actor.userId,
        scope_type: 'COMPANY',
        scope_id: actor.companyId,
        effect: 'ALLOW',
      } satisfies EffectiveScope,
    ],
    CUSTOMER: [{ id: customer, company_id: actor.companyId }],
    CAPTURE_TIME: [{ captured_at: new Date('2026-10-26T00:00:00Z') }],
    ROWS: [row(1, '100.00'), row(2, '-25.00'), row(3, '5.00', null)],
    TOTAL_CONTROL: [{ row_count: '3', signed_total: '80.00' }],
    GROUP_CONTROL: [
      { sales_invoice_id: invoice, row_count: '2', signed_total: '75.00' },
      { sales_invoice_id: null, row_count: '1', signed_total: '5.00' },
    ],
  };
  fail: Step | 'BEGIN' | 'COMMIT' | undefined;
  error: Error = Object.assign(new Error('private connection data must not escape'), {
    code: '42P01',
  });
  onSession: (() => void) | undefined;
  init() {
    return Promise.resolve();
  }
  acquireConnection() {
    this.events.push('acquire');
    return Promise.resolve(this);
  }
  beginTransaction(connection: DatabaseConnection, settings: TransactionSettings) {
    expect(connection).toBe(this);
    this.events.push('begin');
    this.settings = settings;
    return this.fail === 'BEGIN' ? Promise.reject(this.error) : Promise.resolve();
  }
  commitTransaction(connection: DatabaseConnection) {
    expect(connection).toBe(this);
    this.events.push('commit');
    return this.fail === 'COMMIT' ? Promise.reject(this.error) : Promise.resolve();
  }
  rollbackTransaction(connection: DatabaseConnection) {
    expect(connection).toBe(this);
    this.events.push('rollback');
    return Promise.resolve();
  }
  releaseConnection(connection: DatabaseConnection) {
    expect(connection).toBe(this);
    this.events.push('release');
    return Promise.resolve();
  }
  destroy() {
    this.events.push('destroy');
    return Promise.resolve();
  }
  executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const text = query.sql.replace(/\s+/g, ' ').trim();
    const step: Step = text.includes('FROM users u')
      ? 'AUTHORIZATION'
      : text.includes('FROM user_roles ur')
        ? 'PERMISSION'
        : text.includes('FROM user_scopes us')
          ? 'SCOPES'
          : text.includes('FROM customers')
            ? 'CUSTOMER'
            : text === 'SELECT clock_timestamp() AS captured_at'
              ? 'CAPTURE_TIME'
              : text.includes('GROUP BY sales_invoice_id')
                ? 'GROUP_CONTROL'
                : text.includes('count(*)')
                  ? 'TOTAL_CONTROL'
                  : 'ROWS';
    this.queries.push({ step, sql: text, parameters: query.parameters });
    if (this.fail === step) return Promise.reject(this.error);
    if (step === 'AUTHORIZATION') this.onSession?.();
    return Promise.resolve({ rows: structuredClone(this.responses[step]) as R[] });
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('Streaming is outside this capture');
  }
}
const databases: Array<Kysely<DatabaseSchema>> = [];
function fixture() {
  const driver = new FakeDriver();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (database) => new PostgresIntrospector(database),
    },
  });
  databases.push(db);
  return { driver, reader: new ReceivableCanonicalReader(db, new AccessPolicyService(db)) };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.destroy()));
});

describe('PAY-07/PAY-08 / AC-REC-01-02,03,05 inactive Finance reader with fake driver', () => {
  it('binds all source reads to one repeatable-read, read-only transaction and reconciles independently', async () => {
    const { driver, reader } = fixture();
    const result = await reader.captureCustomer(actor, customer);
    expect(result).toMatchObject({
      status: 'RECONCILED',
      basis: 'SERVER_CAPTURE_CONTRACT_ONLY',
      projection: { balance: '80.00', entry_count: 3 },
    });
    if (result.status !== 'RECONCILED') throw new Error('Expected synthetic reconciliation');
    expect(result.entries[0]).toMatchObject({
      occurred_at: '2026-10-20T00:00:00.000Z',
      created_at: '2026-10-21T00:00:00.000Z',
      payment_allocation_id: null,
      due_date: null,
    });
    expect(Object.isFrozen(result.entries)).toBe(true);
    expect(Object.isFrozen(result.entries[0])).toBe(true);
    expect(driver.settings).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    expect(driver.events).toEqual(['acquire', 'begin', 'commit', 'release']);
    expect(driver.queries.map((query) => query.step)).toEqual([
      'AUTHORIZATION',
      'PERMISSION',
      'SCOPES',
      'CUSTOMER',
      'CAPTURE_TIME',
      'ROWS',
      'TOTAL_CONTROL',
      'GROUP_CONTROL',
    ]);
    const ledger = driver.queries.filter((query) =>
      ['ROWS', 'TOTAL_CONTROL', 'GROUP_CONTROL'].includes(query.step),
    );
    expect(ledger).toHaveLength(3);
    for (const query of ledger) {
      expect(query.parameters).toEqual([actor.companyId, customer]);
      expect(query.sql).toContain('WHERE company_id=$1::uuid AND customer_id=$2::uuid');
      expect(query.sql).not.toMatch(/\b(?:LIMIT|OFFSET|INSERT|UPDATE|DELETE|exposure_cache)\b/i);
    }
    expect(ledger[0]!.sql).toContain('amount_delta::text AS amount_delta');
    expect(ledger[0]!.sql).toContain("to_char(due_date,'YYYY-MM-DD') AS due_date");
  });

  it('only reconstructs known zero for an existing customer and explicit empty controls', async () => {
    const { driver, reader } = fixture();
    driver.responses.ROWS = [];
    driver.responses.TOTAL_CONTROL = [{ row_count: '0', signed_total: '0.00' }];
    driver.responses.GROUP_CONTROL = [];
    expect(await reader.captureCustomer(actor, customer)).toMatchObject({
      status: 'RECONCILED',
      entries: [],
      projection: { balance: '0.00' },
    });
  });

  it('does not equate a missing/foreign customer with zero or reveal another company', async () => {
    const { driver, reader } = fixture();
    driver.responses.CUSTOMER = [];
    await expect(reader.captureCustomer(actor, id(99))).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(driver.queries.at(-1)?.parameters).toEqual([actor.companyId, id(99)]);
    expect(driver.queries.some((query) => query.step === 'ROWS')).toBe(false);
    expect(driver.events).toEqual(['acquire', 'begin', 'rollback', 'release']);
  });

  it('rejects revoked/expired session before permission or financial source reads', async () => {
    const { driver, reader } = fixture();
    driver.responses.AUTHORIZATION = [];
    await expect(reader.captureCustomer(actor, customer)).rejects.toMatchObject({
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(driver.queries).toHaveLength(1);
    expect(driver.queries[0]?.sql).toContain('s.security_epoch=$4');
    expect(driver.queries[0]?.sql).toContain('s.revoked_at IS NULL');
    expect(driver.queries[0]?.sql).toContain('s.absolute_expires_at>clock_timestamp()');
  });

  it.each(['missing', 'deny'] as const)(
    'rejects %s Finance permission before customer data',
    async (mode) => {
      const { driver, reader } = fixture();
      driver.responses.PERMISSION =
        mode === 'missing'
          ? []
          : [{ code: 'finance.receivable.read', has_allow: true, has_deny: true }];
      await expect(reader.captureCustomer(actor, customer)).rejects.toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });
      expect(driver.queries.map((query) => query.step)).toEqual(['AUTHORIZATION', 'PERMISSION']);
    },
  );

  it.each(['company-deny', 'branch-only', 'child-deny'] as const)(
    'withholds a complete ledger for %s scope',
    async (mode) => {
      const { driver, reader } = fixture();
      const allow = {
        source: 'USER',
        source_id: actor.userId,
        scope_type: 'COMPANY',
        scope_id: actor.companyId,
        effect: 'ALLOW',
      };
      driver.responses.SCOPES =
        mode === 'company-deny'
          ? [{ ...allow, effect: 'DENY' }]
          : mode === 'branch-only'
            ? [{ ...allow, scope_type: 'BRANCH', scope_id: id(8) }]
            : [allow, { ...allow, scope_type: 'BRANCH', scope_id: id(8), effect: 'DENY' }];
      await expect(reader.captureCustomer(actor, customer)).rejects.toMatchObject({
        status: 403,
        code: 'SCOPE_FORBIDDEN',
      });
      expect(driver.queries.some((query) => query.step === 'CUSTOMER')).toBe(false);
    },
  );

  it('rejects invalid customer or client-added context fields before acquiring a connection', async () => {
    const { driver, reader } = fixture();
    await expect(reader.captureCustomer(actor, "' OR 1=1")).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
    });
    await expect(
      reader.captureCustomer(
        { ...actor, captured_at: '2026-10-26T00:00:00Z' } as ActorContext,
        customer,
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(driver.events).toEqual([]);
  });

  it('copies server identity before awaiting the driver', async () => {
    const { driver, reader } = fixture(),
      caller = { ...actor };
    driver.onSession = () => {
      caller.companyId = id(99);
      caller.sessionId = id(98);
    };
    expect(await reader.captureCustomer(caller, customer)).toHaveProperty('status', 'RECONCILED');
    expect(driver.queries.filter((query) => query.step === 'ROWS')[0]?.parameters).toEqual([
      actor.companyId,
      customer,
    ]);
  });

  it.each([
    'BEGIN',
    'AUTHORIZATION',
    'CUSTOMER',
    'CAPTURE_TIME',
    'ROWS',
    'TOTAL_CONTROL',
    'GROUP_CONTROL',
    'COMMIT',
  ] as const)(
    'failure at %s preserves the safe stage/SQLSTATE and never returns partial rows or retries',
    async (stage) => {
      const { driver, reader } = fixture();
      driver.fail = stage;
      const result = await reader.captureCustomer(actor, customer);
      expect(result).toEqual({
        status: 'UNKNOWN',
        reason: 'SOURCE_UNAVAILABLE',
        stage,
        sql_state: '42P01',
      });
      expect(JSON.stringify(result)).not.toContain('private connection data');
      expect(driver.events.filter((event) => event === 'acquire')).toHaveLength(1);
      expect(driver.events.at(-1)).toBe('release');
      if (stage !== 'BEGIN') expect(driver.events).toContain('rollback');
    },
  );

  it('keeps non-SQLSTATE error text/code out of returned diagnostics', async () => {
    const { driver, reader } = fixture();
    driver.fail = 'ROWS';
    driver.error = Object.assign(new Error('token/private-key'), {
      code: 'secret-connection-string',
    });
    expect(await reader.captureCustomer(actor, customer)).toEqual({
      status: 'UNKNOWN',
      reason: 'SOURCE_UNAVAILABLE',
      stage: 'ROWS',
    });
  });

  it.each(['3.0', 'NaN', '9007199254740992', 3])(
    'invalid driver count %j is unknown, never coerced/rounded',
    async (count) => {
      const { driver, reader } = fixture();
      driver.responses.TOTAL_CONTROL = [{ row_count: count, signed_total: '80.00' }];
      expect(await reader.captureCustomer(actor, customer)).toEqual({
        status: 'UNKNOWN',
        reason: 'INVALID_SOURCE_DATA',
        stage: 'TOTAL_CONTROL',
      });
      expect(driver.events).toEqual(['acquire', 'begin', 'rollback', 'release']);
    },
  );

  it('retains independent control mismatch instead of calculating controls from truncated rows', async () => {
    const { driver, reader } = fixture();
    driver.responses.ROWS.pop();
    expect(await reader.captureCustomer(actor, customer)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'CAPTURE_REJECTED',
      stage: 'VALIDATION',
      validation: { reason: 'ROW_PROJECTION_UNKNOWN', detail: 'COUNT_MISMATCH' },
    });
    expect(driver.events).toContain('rollback');
  });

  it('rejects a wrong independent group even when count and total still match', async () => {
    const { driver, reader } = fixture();
    driver.responses.GROUP_CONTROL = [
      { sales_invoice_id: id(99), row_count: '2', signed_total: '75.00' },
      { sales_invoice_id: null, row_count: '1', signed_total: '5.00' },
    ];
    expect(await reader.captureCustomer(actor, customer)).toMatchObject({
      status: 'UNKNOWN',
      validation: { reason: 'CONTROL_RECONCILIATION_MISMATCH' },
    });
  });

  it('fails closed on missing group controls instead of dropping the unassigned group', async () => {
    const { driver, reader } = fixture();
    driver.responses.GROUP_CONTROL = [];
    expect(await reader.captureCustomer(actor, customer)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'CAPTURE_REJECTED',
    });
  });

  it('rejects an invalid database clock without reading ledger or guessing local time', async () => {
    const { driver, reader } = fixture();
    driver.responses.CAPTURE_TIME = [{ captured_at: new Date('invalid') }];
    expect(await reader.captureCustomer(actor, customer)).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_SOURCE_DATA',
      stage: 'CAPTURE_TIME',
    });
    expect(driver.queries.some((query) => query.step === 'ROWS')).toBe(false);
  });

  it('preserves complete-row null/type validation through the mapper', async () => {
    const { driver, reader } = fixture();
    const broken = { ...row(1, '100.00') } as Record<string, unknown>;
    delete broken.payment_allocation_id;
    driver.responses.ROWS[0] = broken;
    expect(await reader.captureCustomer(actor, customer)).toMatchObject({
      status: 'UNKNOWN',
      reason: 'CAPTURE_REJECTED',
      validation: { detail: 'INVALID_SNAPSHOT' },
    });
  });
});
