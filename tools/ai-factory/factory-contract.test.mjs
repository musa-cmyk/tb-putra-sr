import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const parse = (path) => {
  const document = YAML.parseDocument(read(path), { uniqueKeys: true });
  assert.equal(document.errors.length, 0, path + ': YAML errors');
  return document.toJS();
};

test('GitHub Issue forms have valid mandatory structure and no auto-execution grant', () => {
  for (const path of [
    '.github/ISSUE_TEMPLATE/factory-task.yml',
    '.github/ISSUE_TEMPLATE/bug-report.yml',
  ]) {
    const form = parse(path);
    assert.equal(typeof form.name, 'string');
    assert.equal(typeof form.description, 'string');
    assert.equal(typeof form.title, 'string');
    assert.ok(Array.isArray(form.body) && form.body.length > 1);
    const ids = new Set();
    for (const field of form.body) {
      assert.ok(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes'].includes(field.type));
      assert.ok(field.attributes && typeof field.attributes === 'object');
      if (field.type !== 'markdown') {
        assert.ok(typeof field.id === 'string' && field.id.length > 0);
        assert.ok(!ids.has(field.id), 'duplicate field ID: ' + field.id);
        ids.add(field.id);
        assert.ok(typeof field.attributes.label === 'string');
      } else {
        assert.ok(typeof field.attributes.value === 'string');
      }
      if (field.type === 'dropdown') {
        assert.ok(Array.isArray(field.attributes.options) && field.attributes.options.length > 0);
      }
    }
    assert.ok(form.body.some((field) => field.validations?.required === true));
    assert.match(read(path), /not (permission|authorize)|does not authorize/i);
  }
});

test('Pull Request template explicitly preserves owner merge and deployment control', () => {
  const template = read('.github/pull_request_template.md');
  for (const text of ['Base SHA:', 'Head SHA:', 'NOT RUN', 'Merge requires separate']) {
    assert.ok(template.includes(text), 'missing PR template field ' + text);
  }
});

test('GitHub CI keeps checks, read-only credentials and single repository concurrency', () => {
  const workflow = parse('.github/workflows/ci.yml');
  assert.equal(workflow.name, 'F0-A contract verification');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency.group, 'f0-a-${{ github.repository }}');
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  // Owner approved 45 minutes on 2026-11-14: the suite grew past 30 on slower runners.
  assert.equal(workflow.jobs.verify['timeout-minutes'], 45);
  const steps = workflow.jobs.verify.steps;
  const checkout = steps.find((step) => step.uses === 'actions/checkout@v5');
  assert.equal(checkout?.with?.['persist-credentials'], false);
  const commands = steps.filter((step) => typeof step.run === 'string').map((step) => step.run);
  for (const command of [
    'pnpm test:postgres',
    'pnpm openapi:lint',
    'pnpm openapi:generate',
    'pnpm format:check',
    'pnpm lint',
    'pnpm typecheck',
    'pnpm test:coverage',
    'pnpm audit --prod',
    'pnpm build',
    'pnpm test:e2e --workers=1 --retries=0',
  ]) {
    assert.ok(commands.includes(command), 'missing existing CI check: ' + command);
  }
});

test('Agent instructions preserve the prior authoritative reading order', () => {
  const agents = read('AGENTS.md');
  assert.match(agents, /Before Modifying Code/);
  assert.match(agents, /AI_CONTEXT\.md/);
  assert.match(agents, /Non-Negotiable Rules/);
  assert.match(agents, /merge or deploy/);
});
