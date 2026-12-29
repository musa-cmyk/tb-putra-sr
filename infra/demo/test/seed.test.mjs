import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEMO_POLICIES,
  DEMO_ROLES,
  DEMO_USERS,
  ensureDemoUser,
  fixedDemoPassword,
} from '../seed/accounts.mjs';
import { DEMO_BRANCHES } from '../seed/branches.mjs';
import { CATEGORIES, PRODUCTS, REASONS, UNITS } from '../seed/catalog.mjs';
import { stepKey } from '../seed/http.mjs';
import { PHOTO_DIR, PHOTO_MAX_BYTES, photoFiles, seedProductPhotos } from '../seed/photos.mjs';

const root = new URL('../../../', import.meta.url).pathname;
const migrations = readdirSync(join(root, 'packages/database/migrations'))
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(join(root, 'packages/database/migrations', name), 'utf8'))
  .join('\n');

test('every demo role permission is a quoted code in the migration catalog', () => {
  for (const [code, role] of Object.entries(DEMO_ROLES)) {
    assert.equal(new Set(role.permissions).size, role.permissions.length, `${code} has duplicates`);
    for (const permission of role.permissions) {
      const [prefix, action] = [
        permission.slice(0, permission.lastIndexOf('.')),
        permission.split('.').at(-1),
      ];
      const listed =
        migrations.includes(`'${permission}'`) ||
        (migrations.includes(`'${prefix}'`) && migrations.includes(`'${action}'`));
      assert.ok(listed, `${code}: ${permission} not found in migrations`);
    }
  }
});

test('checker and maker stay separate', () => {
  const approve = (code) => DEMO_ROLES[code].permissions.includes('approval.action.create');
  assert.equal(approve('DEMO_PEMERIKSA'), true);
  for (const code of ['DEMO_KASIR', 'DEMO_GUDANG', 'DEMO_PEMILIK'])
    assert.equal(approve(code), false);
  assert.deepEqual(
    DEMO_USERS.map((u) => u.username),
    ['kasir', 'pemeriksa', 'gudang'],
  );
  const keys = DEMO_POLICIES.map(([module, action]) => `${module}/${action}`);
  assert.equal(new Set(keys).size, keys.length);
  for (const action of [
    'cash.session.close_variance',
    'sales.runtime.activate',
    'master.payment_method.update',
    'sales.order.void',
    'sales.order.credit_override',
  ])
    assert.ok(
      DEMO_POLICIES.some(([, code]) => code === action),
      action,
    );
});

test('sample catalog is internally consistent and clearly sample data', () => {
  const units = new Set(UNITS.map(([code]) => code));
  const categories = new Set(CATEGORIES.map(([code]) => code));
  const codes = new Set();
  for (const [code, name, category, unit, selling, minimum, stock] of PRODUCTS) {
    assert.ok(!codes.has(code), `duplicate ${code}`);
    codes.add(code);
    assert.ok(name.length > 0 && name.length <= 200);
    assert.ok(categories.has(category), `${code} category`);
    assert.ok(units.has(unit), `${code} unit`);
    assert.match(selling, /^(0|[1-9]\d*)\.\d{2}$/);
    assert.match(minimum, /^(0|[1-9]\d*)\.\d{2}$/);
    assert.ok(Number(minimum) <= Number(selling), `${code} minimum above selling`);
    assert.match(stock, /^[1-9]\d*$/);
  }
  assert.equal(PRODUCTS.length, 20);
  assert.ok(REASONS.some(([module, code]) => module === 'INVENTORY' && code === 'OPENING'));
  assert.ok(REASONS.some(([module]) => module === 'cash.variance'));
  assert.ok(REASONS.some(([module]) => module === 'payment.cancel'));
  assert.ok(REASONS.some(([module]) => module === 'sales.void'));
  assert.ok(REASONS.some(([module]) => module === 'sales.credit_override'));
});

test('step keys are stable UUID-shaped and distinct per step', () => {
  const a = stepKey('role', 'DEMO_KASIR');
  assert.equal(a, stepKey('role', 'DEMO_KASIR'));
  assert.notEqual(a, stepKey('role', 'DEMO_GUDANG'));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('seed refuses to run without its environment or outside staging', () => {
  const script = join(root, 'infra/demo/seed/seed-demo.mjs');
  const run = (env) =>
    spawnSync(process.execPath, [script], {
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    });
  const missing = run({});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing environment DATABASE_URL/);
  const production = run({
    DATABASE_URL: 'postgresql://u:do-not-print@db.example.invalid/x',
    PASSWORD_PEPPER: 'x',
    BOOTSTRAP_ADMIN_PASSWORD: 'x',
    APP_ENV: 'production',
    DEMO_HOSTNAME: 'demo.example.com',
  });
  assert.equal(production.status, 1);
  assert.match(production.stderr, /APP_ENV must be staging/);
  assert.doesNotMatch(production.stdout + production.stderr, /do-not-print/);
});

test('DEMO-ONLINE-5: branch config is complete and the branch cashier is a plain cashier', () => {
  const codes = new Set(['PST']);
  for (const branch of DEMO_BRANCHES) {
    for (const code of [
      branch.code,
      branch.warehouse.code,
      branch.location.code,
      branch.counter.code,
    ]) {
      assert.ok(code.length > 0 && code.length <= 32, code);
      assert.ok(!codes.has(code), `duplicate ${code}`);
      codes.add(code);
    }
    assert.ok(branch.name.length <= 160 && branch.counter.name.length <= 96);
    assert.ok(branch.address.city && branch.address.postal_code);
    assert.equal(branch.cashier.role, 'DEMO_KASIR');
    assert.equal(DEMO_ROLES.DEMO_KASIR.permissions.includes('approval.action.create'), false);
    for (const [, , , , , , stock] of PRODUCTS) assert.match(branch.quantity(stock), /^[1-9]\d*$/);
  }
  // The Pusat cashier is limited to Toko Pusat; the Owner keeps company-wide reads.
  assert.equal(DEMO_USERS.find((u) => u.username === 'kasir').branch, 'PST');
  for (const read of ['sales.order.read', 'inventory.balance.read', 'cash.session.read'])
    assert.ok(DEMO_ROLES.DEMO_PEMILIK.permissions.includes(read), read);
});

function fakeContext({ scopes, branches }) {
  const calls = [];
  const api = {
    page: async () => ({ data: [{ id: 'u-1', username: 'kasir-smu' }], meta: {} }),
    get: async (_t, path) =>
      path.endsWith('/scopes') ? scopes : path.endsWith('/roles') ? [{ role_id: 'r-kasir' }] : null,
    post: async (_t, path, body, options) => {
      calls.push(['POST', path, body, options.key]);
      return { id: 'u-1' };
    },
    delete: async (_t, path, options) => calls.push(['DELETE', path, null, options.key]),
  };
  const sql = (strings) => ({
    execute: async () => ({
      rows: strings.join('?').includes('FROM branches')
        ? branches
        : [{ account_status: 'ACTIVE', no_password: false }],
    }),
  });
  return {
    calls,
    ctx: {
      api,
      admin: 'token',
      db: {},
      sql,
      company: 'c-1',
      env: {},
      security: {},
      roles: new Map([['DEMO_KASIR', { id: 'r-kasir' }]]),
      onCredential: () => {},
      credentials: [],
      log: () => {},
    },
  };
}

test('DEMO-ONLINE-5: a branch cashier gets company ALLOW plus DENY on every other branch', async () => {
  const branches = [
    { id: 'b-pst', code: 'PST' },
    { id: 'b-smu', code: 'SMU' },
  ];
  const stale = {
    source: 'USER',
    scope_type: 'BRANCH',
    scope_id: 'b-smu',
    effect: 'ALLOW',
    scope_key: 'k1',
  };
  const first = fakeContext({ scopes: [stale], branches });
  await ensureDemoUser(first.ctx, { username: 'kasir-smu', role: 'DEMO_KASIR', branch: 'SMU' });
  const posted = first.calls.filter(([m, p]) => m === 'POST' && p.endsWith('/scopes'));
  assert.deepEqual(
    posted.map(([, , body]) => body),
    [
      { scope_type: 'COMPANY', scope_id: 'c-1', effect: 'ALLOW' },
      { scope_type: 'BRANCH', scope_id: 'b-pst', effect: 'DENY' },
    ],
  );
  assert.deepEqual(
    first.calls.filter(([m]) => m === 'DELETE').map(([, p]) => p),
    ['/api/v1/users/u-1/scopes/k1'],
  );
  assert.ok(posted.every(([, , , key]) => /^[0-9a-f-]{36}$/.test(key)));

  // Already correct: nothing is written.
  const done = fakeContext({
    scopes: [
      { source: 'USER', scope_type: 'COMPANY', scope_id: 'c-1', effect: 'ALLOW', scope_key: 'a' },
      { source: 'USER', scope_type: 'BRANCH', scope_id: 'b-pst', effect: 'DENY', scope_key: 'b' },
      { source: 'ROLE', scope_type: 'BRANCH', scope_id: 'b-x', effect: 'ALLOW', scope_key: null },
    ],
    branches,
  });
  await ensureDemoUser(done.ctx, { username: 'kasir-smu', role: 'DEMO_KASIR', branch: 'SMU' });
  assert.deepEqual(done.calls, []);

  await assert.rejects(
    ensureDemoUser(fakeContext({ scopes: [], branches }).ctx, {
      username: 'x',
      role: 'DEMO_KASIR',
      branch: 'NOPE',
    }),
    /cabang NOPE/,
  );
});

test('DEMO-ACCOUNT-01: the fixed password is optional, checked, and never the admin one', () => {
  assert.equal(fixedDemoPassword({}), null);
  assert.equal(fixedDemoPassword({ DEMO_ACCOUNT_PASSWORD: '' }), null);
  assert.equal(fixedDemoPassword({ DEMO_ACCOUNT_PASSWORD: 'contoh-tetap-12' }), 'contoh-tetap-12');
  for (const value of ['pendek', ' contoh-tetap-12', 'x'.repeat(129)])
    assert.throws(() => fixedDemoPassword({ DEMO_ACCOUNT_PASSWORD: value }), /12-128/);
  assert.throws(
    () =>
      fixedDemoPassword({
        DEMO_ACCOUNT_PASSWORD: 'contoh-tetap-12',
        BOOTSTRAP_ADMIN_PASSWORD: 'contoh-tetap-12',
      }),
    /password admin/,
  );
});

// DEMO-PHOTO-1: every demo product ships one small JPEG photo without metadata.
test('demo product photos match the catalog and stay small', () => {
  const files = photoFiles();
  assert.deepEqual(
    files.map(([code]) => code),
    PRODUCTS.map(([code]) => code).sort(),
  );
  for (const [code, name] of files) {
    const bytes = readFileSync(new URL(name, PHOTO_DIR));
    assert.ok(bytes.length > 2_000 && bytes.length <= PHOTO_MAX_BYTES, `${code} size`);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], `${code} is JPEG`);
    assert.equal(bytes.includes(Buffer.from('Exif')), false, `${code} has no EXIF`);
  }
});

test('photo seed sets missing photos once and skips identical ones', async () => {
  const [[code, name]] = photoFiles();
  const sha = (await import('node:crypto'))
    .createHash('sha256')
    .update(readFileSync(new URL(name, PHOTO_DIR)))
    .digest('hex');
  const run = async (current) => {
    const calls = [];
    const api = {
      get: async (_token, path) => {
        calls.push(['GET', path]);
        return { id: 'p-1', version_no: 3, image_sha256: current };
      },
      putBytes: async (_token, path, bytes, options) => {
        calls.push(['PUT', path, bytes.length, options]);
        return {};
      },
    };
    const logs = [];
    const result = await seedProductPhotos({
      api,
      maker: () => 't',
      products: new Map([[code, { id: 'p-1' }]]),
      log: (line) => logs.push(line),
    });
    return { calls, result, logs };
  };
  const first = await run(null);
  const put = first.calls.find(([method]) => method === 'PUT');
  assert.equal(put[1], '/api/v1/master/products/p-1/image');
  assert.equal(put[3].version, 3);
  assert.equal(put[3].key, stepKey('product-photo', code, sha));
  assert.equal(first.result.set, 1);
  assert.ok(first.result.missing.length > 0, 'other products are not in this fake catalog');

  const again = await run(sha);
  assert.equal(
    again.calls.some(([method]) => method === 'PUT'),
    false,
  );
  assert.equal(again.result.same, 1);
});

test('PAY-NC-01a sample non-cash methods and bank account are clearly sample data', async () => {
  const { COUNTER_METHODS, NONCASH_METHODS, SAMPLE_BANK } = await import('../seed/config.mjs');
  assert.deepEqual(
    NONCASH_METHODS.map(([, , type]) => type),
    ['BANK_TRANSFER', 'QRIS'],
  );
  assert.deepEqual(COUNTER_METHODS, ['CASH', 'TRANSFER', 'QRIS']);
  assert.match(SAMPLE_BANK.name, /contoh/);
  assert.match(SAMPLE_BANK.account_name, /contoh/);
  assert.match(SAMPLE_BANK.account_no, /^0+$/);
});

test('CRD-01a sample credit is only for the sample contractor', async () => {
  const { SAMPLE_CREDIT } = await import('../seed/catalog.mjs');
  assert.equal(SAMPLE_CREDIT.customer_no, 'C-0001');
  assert.equal(SAMPLE_CREDIT.payment_term_days, 14);
  assert.match(SAMPLE_CREDIT.credit_limit, /^[1-9]\d*$/);
});

test('Owner decision 2026-12-05: the admin (Owner) also holds the Pemeriksa role', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../seed/accounts.mjs', import.meta.url), 'utf8');
  assert.match(source, /for \(const code of \['DEMO_PEMILIK', 'DEMO_PEMERIKSA'\]\)/u);
  // The Pemilik role itself still has no approval right; it comes only with the Pemeriksa role.
  assert.equal(DEMO_ROLES.DEMO_PEMILIK.permissions.includes('approval.action.create'), false);
});

// DEMO-PUB-1: the public catalog hostname is created through the hostname API, then verified once.
test('public hostname: skipped without DEMO_PUBLIC_HOSTNAME, registered once, never misused', async () => {
  const { seedPublicHostname } = await import('../seed/public-host.mjs');
  const calls = [];
  const rows = [];
  const audits = [];
  let affected = 1;
  const api = {
    get: async (_t, path) => (calls.push(['GET', path]), rows),
    post: async (_t, path, body, options) => {
      calls.push(['POST', path, body, options.key]);
      return { id: '00000000-0000-4000-8000-000000000001', verification_token: 'x'.repeat(40) };
    },
  };
  const statements = [];
  const trx = {};
  const db = { transaction: () => ({ execute: async (work) => work(trx) }) };
  const sql = (strings, ...values) => ({
    execute: async (target) => {
      assert.equal(target, trx);
      statements.push({ text: strings.join('?'), values });
      return { numAffectedRows: BigInt(affected) };
    },
  });
  const security = { appendAuditLog: async (target, entry) => audits.push({ target, entry }) };
  const base = {
    api,
    admin: () => 'token',
    log: () => undefined,
    db,
    sql,
    company: 'company-1',
    adminUserId: 'admin-1',
    security,
  };
  assert.equal(await seedPublicHostname({ ...base, hostname: undefined }), null);
  assert.equal(calls.length, 0);

  await seedPublicHostname({ ...base, hostname: ' TBPSR-Katalog.vercel.app ' });
  const posts = calls.filter(([method]) => method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0][2], {
    hostname: 'tbpsr-katalog.vercel.app',
    site_type: 'PUBLIC',
    hostname_type: 'PRIMARY',
    verification_method: 'STAGING_SYSTEM',
  });
  assert.equal(statements.length, 1);
  assert.match(statements[0].text, /site_type=\?/);
  assert.match(statements[0].text, /verification_method='STAGING_SYSTEM'/);
  assert.ok(statements[0].values.includes('PUBLIC'));
  assert.match(statements[0].text, /verification_status='PENDING'/);
  assert.ok(statements[0].values.includes('tbpsr-katalog.vercel.app'));
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target, trx);
  assert.equal(audits[0].entry.action, 'demo.public_hostname.verified');

  affected = 0;
  await assert.rejects(
    seedPublicHostname({ ...base, hostname: 'tbpsr-katalog.vercel.app' }),
    /tidak dapat diverifikasi/,
  );

  calls.length = 0;
  statements.length = 0;
  rows.push({
    hostname: 'tbpsr-katalog.vercel.app',
    site_type: 'PUBLIC',
    verification_status: 'VERIFIED',
    active: true,
  });
  await seedPublicHostname({ ...base, hostname: 'tbpsr-katalog.vercel.app' });
  assert.equal(calls.filter(([method]) => method === 'POST').length, 0);
  assert.equal(statements.length, 0);

  rows[0] = {
    hostname: 'tbpsr-demo.vercel.app',
    site_type: 'OPERATIONS',
    verification_status: 'VERIFIED',
    active: true,
  };
  await assert.rejects(
    seedPublicHostname({ ...base, hostname: 'tbpsr-demo.vercel.app' }),
    /OPERATIONS/,
  );
  await assert.rejects(seedPublicHostname({ ...base, hostname: 'bad host/x' }), /bukan nama host/);
});

test('public catalog: the Owner publishes the website directly; no policy blocks the first publication', async () => {
  assert.ok(DEMO_ROLES.DEMO_PEMILIK.permissions.includes('public.site.publish'));
  assert.equal(DEMO_ROLES.DEMO_PEMERIKSA.permissions.includes('public.site.publish'), false);
  for (const action of ['public.site.publish', 'public.site.unpublish'])
    assert.equal(
      DEMO_POLICIES.some(([, code]) => code === action),
      false,
    );
  const { retirePolicies } = await import('../seed/accounts.mjs');
  const posts = [];
  const api = { post: async (_t, path, body) => (posts.push({ path, body }), {}) };
  const policies = [
    { id: 'p1', module: 'public', action_code: 'public.site.publish', active: true, version_no: 2 },
    {
      id: 'p2',
      module: 'public',
      action_code: 'public.site.unpublish',
      active: false,
      version_no: 1,
    },
    {
      id: 'p3',
      module: 'cash',
      action_code: 'cash.session.close_variance',
      active: true,
      version_no: 1,
    },
  ];
  assert.equal(await retirePolicies({ api, admin: 't', policies, log: () => undefined }), 1);
  assert.deepEqual(posts, [
    { path: '/api/v1/approval-policies/p1/deactivate', body: { expected_version: 2 } },
  ]);
});

// A rerun must never add a second step 1 to a policy that already has one (409 DUPLICATE_BUSINESS_KEY).
test('policy step: kept when active, renumbered when all deactivated, read from the steps list', async () => {
  const { ensurePolicyStep } = await import('../seed/accounts.mjs');
  const run = async (steps) => {
    const posts = [];
    const api = {
      get: async (_t, path) => {
        assert.equal(path, '/api/v1/approval-policies/p1/steps');
        return steps;
      },
      post: async (_t, path, body) => (posts.push({ path, body }), {}),
    };
    const added = await ensurePolicyStep({
      api,
      admin: 'token',
      policy: { id: 'p1' },
      checker: 'role-pemeriksa',
      module: 'public',
      action: 'public.site.publish',
    });
    return { added, posts };
  };
  const kept = await run([{ step_no: 1, active: true }]);
  assert.equal(kept.added, false);
  assert.equal(kept.posts.length, 0);
  const fresh = await run([]);
  assert.equal(fresh.posts[0].body.step_no, 1);
  assert.equal(fresh.posts[0].body.approver_role_id, 'role-pemeriksa');
  assert.equal(fresh.posts[0].body.allow_self_approval, false);
  const renumbered = await run([
    { step_no: 1, active: false },
    { step_no: 2, active: false },
  ]);
  assert.equal(renumbered.posts[0].body.step_no, 3);
});

// DEMO-RESET-1: the reset refuses anything but an explicit staging request.
test('demo reset: refuses without staging and the confirmation phrase', async () => {
  const { assertResetAllowed, CONFIRM_PHRASE } = await import('../reset-demo.mjs');
  const ok = {
    APP_ENV: 'staging',
    DEMO_RESET_CONFIRM: CONFIRM_PHRASE,
    DATABASE_URL: 'postgres://x',
  };
  assert.doesNotThrow(() => assertResetAllowed(ok));
  assert.throws(() => assertResetAllowed({ ...ok, APP_ENV: 'production' }), /staging/);
  assert.throws(() => assertResetAllowed({ ...ok, APP_ENV: undefined }), /staging/);
  assert.throws(
    () => assertResetAllowed({ ...ok, DEMO_RESET_CONFIRM: 'ya' }),
    /DEMO_RESET_CONFIRM/,
  );
  assert.throws(() => assertResetAllowed({ ...ok, DATABASE_URL: '' }), /DATABASE_URL/);
});

test('operations hostnames: each listed name registered as OPERATIONS STAGING, audited', async () => {
  const { seedOperationsHostnames } = await import('../seed/public-host.mjs');
  const posts = [];
  const audits = [];
  const statements = [];
  const trx = {};
  const ctx = {
    api: {
      get: async () => [],
      post: async (_t, _path, body) => (
        posts.push(body),
        { id: '00000000-0000-4000-8000-00000000000a' }
      ),
    },
    admin: () => 't',
    log: () => undefined,
    db: { transaction: () => ({ execute: async (work) => work(trx) }) },
    sql: (strings, ...values) => ({
      execute: async () => (statements.push(values), { numAffectedRows: 1n }),
    }),
    company: 'c',
    adminUserId: 'a',
    security: { appendAuditLog: async (_t, entry) => audits.push(entry) },
  };
  assert.deepEqual(await seedOperationsHostnames({ ...ctx, hostnames: undefined }), []);
  await seedOperationsHostnames({ ...ctx, hostnames: ' TBPSR-Demo.vercel.app , ' });
  assert.deepEqual(posts, [
    {
      hostname: 'tbpsr-demo.vercel.app',
      site_type: 'OPERATIONS',
      hostname_type: 'STAGING',
      verification_method: 'STAGING_SYSTEM',
    },
  ]);
  assert.ok(statements[0].includes('OPERATIONS'));
  assert.equal(audits[0].action, 'demo.operations_hostname.verified');
});

test('CATALOG-BRAND-01 sample brands are complete, unique and marked as sample data', async () => {
  const { BRANDS, EXTRA_CATEGORIES, EXTRA_UNITS, SAMPLE_NOTE } =
    await import('../seed/katalog-merek.mjs');
  const categories = new Set([...CATEGORIES, ...EXTRA_CATEGORIES].map(([code]) => code));
  const units = new Set([...UNITS, ...EXTRA_UNITS].map(([code]) => code));
  assert.equal(categories.size, CATEGORIES.length + EXTRA_CATEGORIES.length);
  assert.equal(new Set(BRANDS.map(([code]) => code)).size, BRANDS.length);
  const goods = BRANDS.flatMap(([, brand, rows]) => rows.map((row) => [brand, ...row]));
  const codes = [...PRODUCTS.map(([code]) => code), ...goods.map(([, code]) => code)];
  assert.equal(new Set(codes).size, codes.length);
  for (const [brand, code, name, category, unit, ...more] of goods) {
    assert.match(code, /^[A-Z0-9-]{3,20}$/);
    assert.ok(name.includes(brand), `${name} names ${brand}`);
    assert.ok(categories.has(category), `${code}: ${category}`);
    assert.ok(units.has(unit), `${code}: ${unit}`);
    assert.deepEqual(more, [], `${code}: no price or stock`);
  }
  assert.match(SAMPLE_NOTE, /contoh/);
});
