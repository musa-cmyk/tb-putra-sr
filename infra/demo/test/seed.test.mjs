import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { DEMO_POLICIES, DEMO_ROLES, DEMO_USERS } from '../seed/accounts.mjs';
import { CATEGORIES, PRODUCTS, REASONS, UNITS } from '../seed/catalog.mjs';
import { stepKey } from '../seed/http.mjs';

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
