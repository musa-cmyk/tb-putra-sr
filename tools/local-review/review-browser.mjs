import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.argv.length !== 2)
  throw new Error('Perintah ini tidak menerima server atau URL database.');
if (existsSync(join(root, 'apps/operations-web/.next/dev/lock')))
  throw new Error(
    'Server development di checkout ini masih terkunci. Koordinasikan sebelum menjalankan review.',
  );
for (const folder of [root, join(root, 'apps/operations-web')]) {
  if (readdirSync(folder).some((name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example'))
    throw new Error(
      'Ada konfigurasi .env lokal. Gunakan checkout review tanpa konfigurasi rahasia.',
    );
}
const run = `browser-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(4).toString('hex')}`;
const output = join(root, '.local/local-review', run);
mkdirSync(output, { recursive: true });
const before = {};
const source = spawnSync(
  'git',
  ['-c', `safe.directory=${root}`, 'ls-files', '-co', '--exclude-standard', '-z'],
  { cwd: root, encoding: 'utf8', windowsHide: true },
);
if (source.status !== 0) throw new Error('Daftar sumber Git tidak dapat dibaca.');
for (const name of source.stdout.split('\0').filter(Boolean)) {
  if (/\.env(?:$|\.)|\.(pem|key|dump)$/i.test(name)) continue;
  before[name] = createHash('sha256')
    .update(readFileSync(join(root, name)))
    .digest('hex');
}
const started = new Date().toISOString();
const result = spawnSync(
  process.execPath,
  [
    'node_modules/@playwright/test/cli.js',
    'test',
    '--config',
    'tools/local-review/playwright.config.mjs',
  ],
  {
    cwd: root,
    env: {
      ...cleanEnvironment(),
      NODE_ENV: 'development',
      LOCAL_REVIEW_BROWSER_OUTPUT: output,
      PLAYWRIGHT_BROWSERS_PATH: join(
        process.env.LOCALAPPDATA ?? process.env.LocalAppData,
        'ms-playwright',
      ),
    },
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 900_000,
  },
);
writeFileSync(join(output, 'browser-tests.log'), (result.stdout ?? '') + (result.stderr ?? ''));
const reportPath = join(output, 'browser-tests.json');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : null;
const changed = Object.entries(before)
  .filter(
    ([name, digest]) =>
      !existsSync(join(root, name)) ||
      createHash('sha256')
        .update(readFileSync(join(root, name)))
        .digest('hex') !== digest,
  )
  .map(([name]) => name);
const evidence = {
  started_at: started,
  finished_at: new Date().toISOString(),
  result:
    result.status === 0 &&
    changed.length === 0 &&
    report?.stats.unexpected === 0 &&
    report?.stats.skipped === 0
      ? 'PASS'
      : 'FAIL',
  exit_code: result.status,
  stats: report?.stats,
  source_unchanged: changed.length === 0,
  changed_source: changed,
  boundary:
    'Browser nyata; respons API diintersep fixture sintetis. Tidak menguji backend atau database dari browser.',
  operations_listen: '127.0.0.1:3187',
  backend_address: '127.0.0.1:1 (tidak tersedia)',
  output,
};
writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify(evidence, null, 2));
if (evidence.result !== 'PASS') process.exitCode = 1;
