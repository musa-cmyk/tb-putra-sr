import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const localWorkflow = new URL('./telegram-notify.yml', import.meta.url);
const installedWorkflow = new URL('../../.github/workflows/telegram-notify.yml', import.meta.url);
const source = readFileSync(existsSync(localWorkflow) ? localWorkflow : installedWorkflow, 'utf8');
const scripts = [];
const lines = source.split(/\r?\n/);
for (let i = 0; i < lines.length; i++) {
  if (lines[i] !== '          script: |') continue;
  const block = [];
  while (i + 1 < lines.length && lines[i + 1].startsWith('            '))
    block.push(lines[++i].slice(12));
  scripts.push(block.join('\n'));
}
assert.equal(scripts.length, 2, 'Workflow must contain exactly two reviewed inline scripts');
const [builder, sender] = scripts;
assert(
  !/uses:\s*actions\/checkout|pull_request\.head\.repo\.clone_url|download-artifact/.test(source),
);
assert(source.includes("github.ref == 'refs/heads/main'"));
assert.equal((source.match(/secrets\.TELEGRAM_BOT_TOKEN/g) || []).length, 1);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const coreMock = () => ({
  outputs: {},
  logs: [],
  failed: [],
  masked: [],
  setOutput(k, v) {
    this.outputs[k] = v;
  },
  info(v) {
    this.logs.push(v);
  },
  setFailed(v) {
    this.failed.push(v);
  },
  setSecret(v) {
    this.masked.push(v);
  },
});
const github = {
  rest: {
    issues: {
      listForRepo: async () => ({
        data: [
          { number: 1, labels: [{ name: 'status:needs-approval' }] },
          { number: 2, labels: [] },
          { pull_request: {}, labels: [] },
        ],
      }),
    },
    pulls: { list: async () => ({ data: [{ number: 3 }] }) },
    actions: {
      listWorkflowRuns: async () => ({
        data: {
          workflow_runs: [{ status: 'completed', conclusion: 'success', head_sha: 'a'.repeat(40) }],
        },
      }),
    },
  },
};
async function build(eventName, payload) {
  const core = coreMock();
  await new AsyncFunction('context', 'github', 'core', builder)(
    { repo: { owner: 'musa-cmyk', repo: 'tb-putra-sr' }, eventName, payload },
    github,
    core,
  );
  return core.outputs.message || '';
}
const pr = {
  number: 12,
  base: { ref: 'main' },
  draft: false,
  head: { sha: 'a'.repeat(40) },
  title: 'ATTACK_SECRET $(curl bad)',
  body: 'INJECT_ME',
  html_url: 'https://evil.test',
};
test('PR metadata excludes untrusted title, body and URL', async () => {
  const m = await build('pull_request_target', { action: 'opened', pull_request: pr });
  assert(m.includes('/pull/12'));
  assert(!/ATTACK_SECRET|INJECT_ME|evil\.test/.test(m));
});
test('draft PR is distinguished from ready', async () => {
  assert(
    (
      await build('pull_request_target', { action: 'opened', pull_request: { ...pr, draft: true } })
    ).includes('Masih draft'),
  );
});
test('ready and review-requested events are recognized', async () => {
  for (const action of ['ready_for_review', 'review_requested'])
    assert(await build('pull_request_target', { action, pull_request: pr }));
});
test('only approval label triggers PR label notification', async () => {
  assert(
    (
      await build('pull_request_target', {
        action: 'labeled',
        label: { name: 'status:needs-approval' },
        pull_request: pr,
      })
    ).includes('persetujuan'),
  );
  assert.equal(
    await build('pull_request_target', {
      action: 'labeled',
      label: { name: 'other' },
      pull_request: pr,
    }),
    '',
  );
});
test('other base branches and invalid numbers are ignored', async () => {
  assert.equal(
    await build('pull_request_target', {
      action: 'opened',
      pull_request: { ...pr, base: { ref: 'other' } },
    }),
    '',
  );
  assert.equal(
    await build('pull_request_target', {
      action: 'opened',
      pull_request: { ...pr, number: '12;curl bad' },
    }),
    '',
  );
});
test('Issue approval requires exact label', async () => {
  const issue = { number: 2, labels: [{ name: 'status:needs-approval' }] };
  assert((await build('issues', { action: 'opened', issue })).includes('tidak menjalankan agent'));
  assert.equal(await build('issues', { action: 'labeled', label: { name: 'other' }, issue }), '');
  assert.equal(await build('issues', { action: 'opened', issue: { number: 2, labels: [] } }), '');
});
test('CI success, failure, cancelled and timeout remain distinct', async () => {
  for (const [conclusion, expected] of [
    ['success', 'BERHASIL'],
    ['failure', 'GAGAL'],
    ['cancelled', 'DIBATALKAN'],
    ['timed_out', 'BATAS WAKTU'],
  ]) {
    assert(
      (
        await build('workflow_run', {
          action: 'completed',
          workflow_run: {
            id: 55,
            name: 'F0-A contract verification',
            path: '.github/workflows/ci.yml',
            head_sha: 'a'.repeat(40),
            conclusion,
          },
        })
      ).includes(expected),
    );
  }
});
test('unknown CI workflows are ignored', async () => {
  assert.equal(
    await build('workflow_run', {
      action: 'completed',
      workflow_run: { id: 55, name: 'OTHER', path: '.github/workflows/other.yml' },
    }),
    '',
  );
});
test('status states pagination and unavailable runtime/WIP explicitly', async () => {
  const m = await build('workflow_dispatch', { inputs: { mode: 'status' } });
  assert(m.includes('halaman pertama maks. 100 entri: 2'));
  assert(m.includes('tidak diperiksa'));
  assert(m.includes('bukan bukti agent'));
});
test('unrecognized manual modes cannot request mutation', async () => {
  assert.equal(await build('workflow_dispatch', { inputs: { mode: 'deploy' } }), '');
});
// Synthetic fixture only; no real credential, HTTP request, or Telegram delivery.
const fixtureEnv = {
  TELEGRAM_BOT_TOKEN: ['0'.repeat(6), 'X'.repeat(24)].join(':'),
  TELEGRAM_CHAT_ID: '1234567',
  TELEGRAM_MESSAGE: 'Synthetic fixture',
};
async function send(changes = {}, mode = 'success') {
  const core = coreMock();
  const requests = [];
  const fetchMock = async (url, options) => {
    requests.push({ url, options });
    if (mode === 'throw') throw new Error(fixtureEnv.TELEGRAM_BOT_TOKEN);
    return { ok: mode !== 'http', json: async () => ({ ok: mode !== 'api' }) };
  };
  await new AsyncFunction('process', 'core', 'fetch', 'AbortSignal', sender)(
    { env: { ...fixtureEnv, ...changes } },
    core,
    fetchMock,
    { timeout: (ms) => ({ timeout: ms }) },
  );
  return { core, requests };
}
test('transport is fixed Telegram HTTPS POST with redirects blocked', async () => {
  const { core, requests } = await send();
  assert.equal(requests.length, 1);
  assert(requests[0].url.startsWith('https://api.telegram.org/bot'));
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.redirect, 'error');
  const body = JSON.parse(requests[0].options.body);
  assert(!body.parse_mode);
  assert(body.link_preview_options.is_disabled);
  assert.equal(core.failed.length, 0);
});
test('secrets are masked and not logged', async () => {
  const { core } = await send();
  assert.equal(core.masked.length, 2);
  assert(!JSON.stringify([...core.logs, ...core.failed]).includes(fixtureEnv.TELEGRAM_BOT_TOKEN));
});
test('network, HTTP and API errors do not print raw error/token or retry', async () => {
  for (const mode of ['throw', 'http', 'api']) {
    const { core, requests } = await send({}, mode);
    assert.equal(core.failed.length, 1);
    assert.equal(requests.length, 1);
    assert(!JSON.stringify([...core.logs, ...core.failed]).includes(fixtureEnv.TELEGRAM_BOT_TOKEN));
  }
});
test('invalid secrets and payload never perform a request', async () => {
  for (const changes of [
    { TELEGRAM_BOT_TOKEN: '' },
    { TELEGRAM_CHAT_ID: 'bad' },
    { TELEGRAM_MESSAGE: '' },
    { TELEGRAM_MESSAGE: 'x'.repeat(3501) },
  ]) {
    const { core, requests } = await send(changes);
    assert.equal(requests.length, 0);
    assert.equal(core.failed.length, 1);
  }
});
