import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextChildArguments } from '../catalog-next-child.mjs';
import { nextChildEnvironment } from '../catalog-next-entry.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const run = 'catalog-20261029120000';
const now = 1793275200000;
const environment = nextChildEnvironment(root, run);
const values = {
  run,
  journal: resolve(root, '../hasil-uji', `catalog-next-${run}`, 'child.jsonl'),
  'preparation-deadline': String(now + 30000),
  'overall-deadline': String(now + 180000),
};

test('Inactive child argument binding matches exact run-local journal and deadlines without startup', () => {
  const context = nextChildArguments(values, now, environment);
  assert.equal(context.journal, values.journal);
  assert.equal(context.runRoot, resolve(root, '.local/local-review', run));
  assert.equal(context.preparation, now + 30000);
  assert.equal(context.overall, now + 180000);
});

test('Wrong target, run, expired or extended deadline fail before allocation/import Next', () => {
  for (const patch of [
    { journal: resolve(root, 'other.jsonl') },
    { run: '../escape' },
    { 'preparation-deadline': String(now) },
    { 'preparation-deadline': String(now + 30001) },
    { 'overall-deadline': String(now + 180001) },
    { 'overall-deadline': 'NaN' },
  ])
    assert.throws(
      () => nextChildArguments({ ...values, ...patch }, now, environment),
      /IDENTITY_OR_DEADLINE/,
    );
});

test('Child refuses absent/wrong owned environment and does not mutate global environment', () => {
  const before = process.env.INTERNAL_API_BASE;
  assert.throws(() => nextChildArguments(values, now, {}), /ENVIRONMENT_CHANGED/);
  assert.throws(
    () =>
      nextChildArguments(values, now, {
        ...environment,
        INTERNAL_API_BASE: 'https://example.invalid',
      }),
    /ENVIRONMENT_CHANGED/,
  );
  assert.equal(process.env.INTERNAL_API_BASE === before, true, 'GLOBAL_ENV_CHANGED');
});
