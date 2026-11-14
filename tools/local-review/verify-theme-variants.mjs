import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserEnvironment, cleanEnvironment } from './verify-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (
  args.length > 1 ||
  (args.length === 1 && !['--forms', '--form-readers', '--po'].includes(args[0]))
)
  throw new Error(
    'Gunakan tanpa argumen, --forms, --form-readers atau --po; tidak menerima target/URL/config.',
  );
const formsOnly = args[0] === '--forms';
const readersOnly = args[0] === '--form-readers';
const poOnly = args[0] === '--po';
const run = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(5).toString('hex');
const output = join(root, '.local/theme-variants', run);
mkdirSync(output, { recursive: true });
const env = cleanEnvironment();
const git = (...args) => {
  const value = spawnSync('git', ['-c', `safe.directory=${root.replaceAll('\\', '/')}`, ...args], {
    cwd: root,
    env,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (value.status !== 0) throw new Error('Pemeriksaan Git gagal.');
  return value.stdout.trimEnd();
};
const snapshot = () =>
  Object.fromEntries(
    git('ls-files', '--cached', '--others', '--exclude-standard')
      .split('\n')
      .filter((path) => existsSync(join(root, path)))
      .map((path) => [
        path,
        createHash('sha256')
          .update(readFileSync(join(root, path)))
          .digest('hex'),
      ]),
  );
const portAvailable = async (port) => {
  const server = createServer();
  try {
    await new Promise((done, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', done);
    });
    await new Promise((done) => server.close(done));
    return true;
  } catch {
    return false;
  }
};
const evidence = {
  run,
  started_at: new Date().toISOString(),
  head: git('rev-parse', 'HEAD'),
  classification: 'BROWSER-SYNTHETIC-NO-DATABASE',
  mode: poOnly
    ? 'po-only'
    : readersOnly
      ? 'transfer-and-po-only'
      : formsOnly
        ? 'forms-only'
        : 'forms-and-transport-guard',
  scope:
    'PRD-ADM-008/BR-14.03: variasi UI existing tanpa command bisnis, backend/database tidak digunakan.',
  source: snapshot(),
  source_mismatches: [],
  result: 'FAIL',
};
try {
  for (const directory of [root, join(root, 'apps/operations-web')])
    if (
      readdirSync(directory).some((name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example')
    )
      throw new Error('Config noncontoh terdeteksi; browser fixture diblokir.');
  if (!(await portAvailable(13731)) || !(await portAvailable(13732)))
    throw new Error('Port pemeriksa terpakai; proses lain tidak akan digunakan atau dihentikan.');
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/@playwright/test/cli.js',
      'test',
      '--config',
      'playwright.theme.config.ts',
      ...(poOnly
        ? ['--grep', 'tema editor PO']
        : readersOnly
          ? ['--grep', 'tema formulir transfer|tema editor PO']
          : formsOnly
            ? ['--grep', 'PRD-ADM-008']
            : []),
    ],
    {
      cwd: root,
      env: {
        ...env,
        ...browserEnvironment(env),
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        THEME_REVIEW_RUN: run,
      },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 780000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  writeFileSync(
    join(output, 'browser.log'),
    (result.stdout || '') + (result.stderr || '') + (result.error?.message || ''),
  );
  const report = JSON.parse(readFileSync(join(output, 'results.json'), 'utf8'));
  evidence.browser = report.stats;
  const after = snapshot();
  evidence.source_mismatches = [
    ...new Set([...Object.keys(evidence.source), ...Object.keys(after)]),
  ].filter((path) => evidence.source[path] !== after[path]);
  evidence.server_closed = await portAvailable(13731);
  evidence.backend_unused = await portAvailable(13732);
  if (
    result.status !== 0 ||
    report.stats.expected !== (poOnly ? 2 : readersOnly ? 4 : formsOnly ? 8 : 10) ||
    report.stats.unexpected ||
    report.stats.skipped ||
    evidence.source_mismatches.length ||
    !evidence.server_closed ||
    !evidence.backend_unused
  )
    throw new Error('Gate browser/fingerprint/isolasi tidak lengkap.');
  evidence.result = 'PASS';
} catch (error) {
  evidence.error = error instanceof Error ? error.message : 'Pemeriksaan gagal.';
  process.exitCode = 1;
} finally {
  evidence.finished_at = new Date().toISOString();
  writeFileSync(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(
    JSON.stringify({
      run,
      result: evidence.result,
      browser: evidence.browser,
      source_mismatches: evidence.source_mismatches,
      server_closed: evidence.server_closed,
      backend_unused: evidence.backend_unused,
      error: evidence.error,
      output: '.local/theme-variants/' + run,
    }),
  );
}
