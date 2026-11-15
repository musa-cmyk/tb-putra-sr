import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../../../', import.meta.url).pathname;
const blueprint = readFileSync(join(root, 'render.yaml'), 'utf8');
const launcher = join(root, 'infra/demo/render-start.sh');

test('blueprint stays on the free Singapore plan and commits no secret values', () => {
  assert.match(blueprint, /^\s+plan: free$/m);
  assert.match(blueprint, /^\s+region: singapore$/m);
  assert.match(blueprint, /^\s+autoDeployTrigger: checksPass$/m);
  assert.match(blueprint, /^\s+dockerfilePath: \.\/infra\/demo\/Dockerfile$/m);
  for (const key of ['DATABASE_URL', 'JWT_PRIVATE_KEY_PEM'])
    assert.match(blueprint, new RegExp(`- key: ${key}\\n\\s+sync: false`));
  for (const key of [
    'TOKEN_HMAC_KEY_BASE64',
    'ENCRYPTION_KEY_BASE64',
    'PASSWORD_PEPPER',
    'BOOTSTRAP_ADMIN_PASSWORD',
  ])
    assert.match(blueprint, new RegExp(`- key: ${key}\\n\\s+generateValue: true`));
  assert.doesNotMatch(blueprint, /postgres(?:ql)?:\/\/|PRIVATE KEY|value: [A-Za-z0-9+/]{32,}/);
  assert.match(blueprint, /- key: APP_ENV\n\s+value: staging/);
});

const run = (env) =>
  spawnSync('bash', [launcher], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
const complete = {
  DATABASE_URL: 'postgresql://user:do-not-print@db.example.invalid:5432/postgres',
  JWT_PRIVATE_KEY_PEM: 'x',
  TOKEN_HMAC_KEY_BASE64: 'x',
  ENCRYPTION_KEY_BASE64: 'x',
  PASSWORD_PEPPER: 'x',
  BOOTSTRAP_ADMIN_PASSWORD: 'x',
};

test('launcher refuses missing secrets without starting anything or echoing values', () => {
  const partial = { ...complete };
  delete partial.DATABASE_URL;
  const result = run(partial);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing environment DATABASE_URL/);
  assert.doesNotMatch(result.stdout + result.stderr, /Demo start: database release/);
});

test('launcher refuses any APP_ENV other than staging', () => {
  for (const APP_ENV of ['production', 'development']) {
    const result = run({ ...complete, APP_ENV, DEMO_HOSTNAME: 'demo.example.com' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /APP_ENV must be staging/);
    assert.doesNotMatch(result.stdout + result.stderr, /do-not-print/);
  }
});

test('launcher rejects an invalid JWT key before touching the database', () => {
  const result = run({ ...complete, DEMO_HOSTNAME: 'demo.example.com' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid JWT_PRIVATE_KEY_PEM/);
  assert.doesNotMatch(result.stdout, /database release/);
  assert.doesNotMatch(result.stdout + result.stderr, /do-not-print/);
});

test('public key is derived from the one pasted RSA private key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).trim().replaceAll('\n', '\\n');
  const result = spawnSync(process.execPath, [join(root, 'infra/demo/public-key.mjs')], {
    env: { JWT_PRIVATE_KEY_PEM: pem },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(
    result.stdout.replaceAll('\\n', '\n'),
    publicKey.export({ type: 'spki', format: 'pem' }).trim(),
  );
});

test('owner key file holds one private key line and is never overwritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-key-'));
  const file = join(dir, 'render.env');
  const script = join(root, 'infra/demo/make-owner-env.mjs');
  const first = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  assert.equal(first.status, 0);
  assert.equal(first.stdout, 'written\n');
  const content = readFileSync(file, 'utf8');
  assert.match(
    content,
    /^JWT_PRIVATE_KEY_PEM=-----BEGIN PRIVATE KEY-----\\n.+\\n-----END PRIVATE KEY-----\n$/,
  );
  const pem = content.slice('JWT_PRIVATE_KEY_PEM='.length).trim().replaceAll('\\n', '\n');
  assert.equal(createPrivateKey(pem).asymmetricKeyType, 'rsa');
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o077, 0);
  writeFileSync(file, 'kept');
  const second = spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  assert.notEqual(second.status, 0);
  assert.equal(readFileSync(file, 'utf8'), 'kept');
});

test('owner file can carry the database URL template, never a real password', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-key-'));
  const script = join(root, 'infra/demo/make-owner-env.mjs');
  const template =
    'postgresql://postgres.abc:GANTI_DENGAN_PASSWORD@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true';
  const ok = spawnSync(process.execPath, [script, join(dir, 'a.env'), template], {
    encoding: 'utf8',
  });
  assert.equal(ok.status, 0);
  const lines = readFileSync(join(dir, 'a.env'), 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `DATABASE_URL=${template}`);
  assert.match(lines[1], /^JWT_PRIVATE_KEY_PEM=/);
  for (const bad of [
    template.replace('GANTI_DENGAN_PASSWORD', 'real-secret'),
    template.replace('sslmode=require', 'sslmode=disable'),
    'https://example.com',
  ]) {
    const file = join(dir, `bad-${Math.random()}.env`);
    const result = spawnSync(process.execPath, [script, file, bad], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout + result.stderr, /real-secret/);
  }
});

test('Supabase URLs get encrypted transport; other URLs are left as given', () => {
  const dry = (DATABASE_URL) =>
    run({ ...complete, DATABASE_URL, DEMO_HOSTNAME: 'Demo.Example.com', DEMO_DRY_RUN: '1' });
  const pooler = dry(
    'postgresql://postgres.ref:do-not-print@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres',
  );
  assert.equal(pooler.status, 0);
  assert.equal(
    pooler.stdout,
    'Demo dry run: host=demo.example.com app_env=staging db_tls=require\n',
  );
  const explicit = dry(
    'postgresql://postgres.ref:do-not-print@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=verify-full',
  );
  assert.match(explicit.stdout, /db_tls=as-given/);
  const other = dry('postgresql://user:do-not-print@db.example.invalid:5432/postgres');
  assert.match(other.stdout, /db_tls=as-given/);
  const lookalike = dry('postgresql://u:do-not-print@evil.example.com/x?h=pooler.supabase.com');
  assert.match(lookalike.stdout, /db_tls=as-given/);
  for (const result of [pooler, explicit, other, lookalike])
    assert.doesNotMatch(result.stdout + result.stderr, /do-not-print/);
});
