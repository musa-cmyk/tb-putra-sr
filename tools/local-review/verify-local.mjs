import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const purpose = 'local-review-disposable';
const nativeFiles = [
  'apps/api/test/security/postgres-native.integration.test.ts',
  'apps/api/test/security/inventory-posting.postgres.integration.test.ts',
  'apps/api/test/security/stock-adjustment.postgres.integration.test.ts',
  'apps/api/test/security/stock-opname.postgres.integration.test.ts',
  'apps/api/test/security/stock-transfer.postgres.integration.test.ts',
  'apps/worker/test/approval-expiration.postgres.integration.test.ts',
  'packages/database/test/product-master.postgres.integration.test.ts',
  'packages/database/test/inventory-foundation.postgres.integration.test.ts',
  'apps/api/test/security/purchasing.postgres.integration.test.ts',
  'apps/api/test/security/purchasing-completion.postgres.integration.test.ts',
  'apps/api/test/security/customer-master.postgres.integration.test.ts',
  'apps/api/test/security/customer-children.postgres.integration.test.ts',
  'apps/api/test/security/customer-lifecycle.postgres.integration.test.ts',
  'apps/api/test/security/pricing.postgres.integration.test.ts',
  'apps/api/test/security/pricing-lifecycle.postgres.integration.test.ts',
  'apps/api/test/security/pricing-contract.postgres.integration.test.ts',
  'apps/api/test/contract/pricing.http.integration.test.ts',
  'apps/api/test/security/pricing-manual.postgres.integration.test.ts',
];

export function cleanEnvironment(input = process.env) {
  const output = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      /^(path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|programfiles|programfiles\(x86\)|programdata|number_of_processors)$/i.test(
        key,
      )
    )
      output[key] = value;
  }
  return { ...output, NODE_ENV: 'test', APP_ENV: 'test', NO_COLOR: '1' };
}

export function browserEnvironment(env, platform = process.platform) {
  // Linux uses Playwright's normal per-user cache installed by the existing CI.
  // Windows uses the already installed cache, without inheriting an arbitrary override.
  if (platform !== 'win32') return {};
  const directory = env.LOCALAPPDATA ?? env.LocalAppData;
  if (!directory) throw new Error('Lokasi cache Chromium Windows tidak tersedia.');
  return { PLAYWRIGHT_BROWSERS_PATH: join(directory, 'ms-playwright') };
}

export function assertOwnedContainer(info, expected) {
  const ports = info.NetworkSettings?.Ports?.['5432/tcp'];
  const volumes = info.Mounts?.filter((mount) => mount.Type === 'volume');
  if (
    info.Id !== expected.id ||
    info.Name !== `/${expected.name}` ||
    info.Image !== expected.image ||
    info.Config?.Labels?.['tbpsr.purpose'] !== purpose ||
    info.Config?.Labels?.['tbpsr.review-run'] !== expected.run ||
    Object.keys(info.NetworkSettings?.Networks ?? {}).join() !== 'bridge' ||
    volumes?.length !== 1 ||
    volumes[0].Name !== expected.volume ||
    volumes[0].Destination !== '/var/lib/postgresql/data' ||
    ports?.length !== 1 ||
    ports[0].HostIp !== '127.0.0.1'
  )
    throw new Error('Identitas atau isolasi container uji tidak cocok; operasi dihentikan.');
  return ports[0].HostPort;
}

export function assertOwnedVolume(info, expected) {
  if (
    info.Name !== expected.volume ||
    info.Labels?.['tbpsr.purpose'] !== purpose ||
    info.Labels?.['tbpsr.review-run'] !== expected.run
  )
    throw new Error('Identitas volume uji tidak cocok; pembersihan ditolak.');
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function main(args = process.argv.slice(2)) {
  if (
    args.length !== 1 ||
    ![
      '--native',
      '--purchasing',
      '--runtime',
      '--public',
      '--publication',
      '--site-preview',
      '--site-approval',
      '--scope-uuid',
      '--sales',
      '--opname',
      '--files',
    ].includes(args[0])
  )
    throw new Error(
      'Gunakan: node tools/local-review/verify-local.mjs --native, --purchasing, --runtime, --public, --publication, --site-preview, --site-approval, --scope-uuid, --sales, --opname atau --files. Tidak menerima URL database atau target existing.',
    );
  const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(5).toString('hex')}`;
  const output = join(root, '.local', 'local-review', run);
  const files =
    args[0] === '--site-approval'
      ? ['apps/api/test/security/site-approval.postgres.integration.test.ts']
      : args[0] === '--files'
        ? ['apps/api/test/security/file-report-foundation.postgres.integration.test.ts']
        : args[0] === '--opname'
          ? ['apps/api/test/security/stock-opname.postgres.integration.test.ts']
          : args[0] === '--sales'
            ? ['apps/api/test/security/sales-read.postgres.integration.test.ts']
            : args[0] === '--scope-uuid'
              ? [
                  'apps/api/test/security/scope-uuid-case.test.ts',
                  'apps/api/test/security/site-publication.postgres.integration.test.ts',
                  'apps/api/test/security/product-publication.postgres.integration.test.ts',
                ]
              : args[0] === '--runtime'
                ? [
                    'apps/api/test/security/customer-reviewer-authority.postgres.integration.test.ts',
                    'tools/bootstrap-operations/test/inventory-uat-config.test.ts',
                    'tools/bootstrap-uat-authority/test/receipt-policy.test.ts',
                    'apps/api/test/contract/uat-ceremony.cli.integration.test.ts',
                    'apps/api/test/contract/uat-inventory.http.integration.test.ts',
                    'apps/api/test/contract/uat-maker-checker.http.integration.test.ts',
                  ]
                : args[0] === '--purchasing'
                  ? ['apps/api/test/security/purchasing.postgres.integration.test.ts']
                  : args[0] !== '--native'
                    ? [
                        'apps/api/test/security/public-policy.test.ts',
                        'apps/api/test/security/public-catalog.postgres.integration.test.ts',
                        ...(['--site-preview', '--publication'].includes(args[0])
                          ? ['apps/api/test/security/site-publication.postgres.integration.test.ts']
                          : []),
                        ...(args[0] === '--publication'
                          ? [
                              'apps/api/test/security/product-publication.postgres.integration.test.ts',
                              'apps/api/test/security/site-approval.postgres.integration.test.ts',
                            ]
                          : []),
                      ]
                    : nativeFiles;
  mkdirSync(output, { recursive: true });
  const env = cleanEnvironment();
  const docker =
    process.env.LOCAL_REVIEW_DOCKER ??
    (process.platform === 'win32'
      ? join(
          env.LOCALAPPDATA ?? env.LocalAppData ?? 'C:/Users/LENOVO/AppData/Local',
          'Programs/DockerDesktop/resources/bin/docker.exe',
        )
      : 'docker');
  const dockerContext = process.platform === 'win32' ? ['--context', 'desktop-linux'] : [];
  const password = randomBytes(32).toString('hex');
  const redact = (value) =>
    String(value)
      .replaceAll(password, '[RAHASIA-UJI-DIHAPUS]')
      .replace(/postgres(?:ql)?:\/\/[^\s"']+/g, '[URL-DATABASE-DIHAPUS]');
  const evidence = {
    run,
    started_at: new Date().toISOString(),
    classification: 'LOCAL-SYNTHETIC',
    scope:
      args[0] === '--files'
        ? 'Fondasi internal metadata attachment/report job: izin, parent/scope, hash/redaksi/idempotensi dan rollback/pemulihan sintetis; tidak membuka endpoint file, worker export atau download.'
        : args[0] === '--opname'
          ? 'Regresi targeted F2-A.4 opname: header batch, concurrency/drift/rollback dan pemulihan PostgreSQL sintetis; tidak menerima database aktif.'
          : args[0] === '--sales'
            ? 'SAL-01/03 fondasi baca Sales, fixture berlabel Data contoh, scope/privasi/browser dan pemulihan; create/confirm/post serta konfigurasi bisnis belum tersedia.'
            : args[0] === '--scope-uuid'
              ? 'Regresi targeted UUID scope: empat jenis scope dan endpoint publikasi situs/cabang dengan PostgreSQL/browser sintetis; tanpa mengulang seluruh coverage/E2E/native lama.'
              : args[0] === '--site-preview'
                ? 'PUB-ADM-001..004 native/browser untuk baca, preview dan command situs non-price, regresi anonim/pemulihan sintetis; approval/perubahan harga, gambar dan SHOW_PRICE belum diterima.'
                : args[0] === '--publication'
                  ? 'PUB-ADM-001..014/PUB-AC-016 native HTTP/transaksi/browser, command situs non-price, metadata/sitemap canonical, katalog baca dan pemulihan logis sintetis; approval/perubahan harga, gambar dan SHOW_PRICE belum diterima, bukan penerimaan seluruh v0.1.'
                  : args[0] === '--public'
                    ? 'Katalog baca: browser, API, PostgreSQL sintetis dan pemulihan; publikasi admin serta SHOW_PRICE belum diterima.'
                    : 'Regresi native modul existing dan pemulihan logis; bukan penerimaan seluruh v0.1.',
    source: {},
    source_exclusions: ['apps/operations-web/next-env.d.ts', 'apps/public-web/next-env.d.ts'],
    checks: [],
    databases: [],
    cleanup: {},
    result: 'FAIL',
  };
  const save = () =>
    writeFileSync(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  const command = (binary, argv, options = {}) => {
    const response = spawnSync(binary, argv, {
      cwd: root,
      env,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 900000,
      maxBuffer: 64 * 1024 * 1024,
      ...options,
    });
    if (response.status !== 0) {
      writeFileSync(
        join(output, `command-failure-${Date.now()}.log`),
        redact(response.stderr ?? response.error?.code ?? 'UNKNOWN'),
      );
      throw new Error(
        `Perintah ${options.label ?? argv[0]} gagal (${response.status ?? response.error?.code ?? 'UNKNOWN'}).`,
      );
    }
    return response.stdout;
  };
  const d = (argv, options = {}) =>
    command(docker, [...dockerContext, ...argv], { label: `docker-${argv[0]}`, ...options }).trim();
  const expected = {
    run,
    name: `tbpsr-review-${run}`,
    volume: `tbpsr-review-data-${run}`,
    id: null,
    image: null,
  };
  let createdVolume = false;
  let runtimeWeb;
  const stopRuntimeWeb = async () => {
    if (!runtimeWeb || runtimeWeb.exitCode !== null) return;
    const ended = new Promise((done) => runtimeWeb.once('exit', done));
    runtimeWeb.kill();
    await Promise.race([
      ended,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Server browser runtime gagal berhenti')), 5000),
      ),
    ]);
  };
  try {
    // Do not pull images or use Compose, .env, retained UAT volumes, or business accounts.
    const image = JSON.parse(d(['image', 'inspect', 'postgres:17.9-bookworm']))[0];
    if (!image.Id?.startsWith('sha256:'))
      throw new Error('Image PostgreSQL lokal tidak terverifikasi.');
    expected.image = image.Id;
    const tracked = command('git', [
      '-c',
      `safe.directory=${root}`,
      'ls-files',
      '-co',
      '--exclude-standard',
      '-z',
    ])
      .split('\0')
      .filter(Boolean);
    for (const path of tracked) {
      if (/(^|\/)\.env|\.(?:pem|key|pfx|dump|sql\.gz)$/.test(path)) continue;
      // Next regenerates these declarations for dev/build; they are excluded from this commit.
      if (evidence.source_exclusions.includes(path)) continue;
      const absolute = join(root, path);
      if (existsSync(absolute)) evidence.source[path] = hash(readFileSync(absolute));
    }
    evidence.head = command('git', ['-c', `safe.directory=${root}`, 'rev-parse', 'HEAD']).trim();
    d([
      'volume',
      'create',
      '--label',
      `tbpsr.purpose=${purpose}`,
      '--label',
      `tbpsr.review-run=${run}`,
      expected.volume,
    ]);
    createdVolume = true;
    // Ephemeral test password goes through process environment rather than command arguments/logs.
    expected.id = d(
      [
        'run',
        '--detach',
        '--pull=never',
        '--name',
        expected.name,
        '--label',
        `tbpsr.purpose=${purpose}`,
        '--label',
        `tbpsr.review-run=${run}`,
        '--network',
        'bridge',
        '--publish',
        '127.0.0.1::5432',
        '--mount',
        `type=volume,source=${expected.volume},target=/var/lib/postgresql/data`,
        '--env',
        'POSTGRES_PASSWORD',
        '--env',
        'POSTGRES_USER=review_test',
        '--env',
        'POSTGRES_DB=tbpsr_test',
        image.Id,
      ],
      { env: { ...env, POSTGRES_PASSWORD: password } },
    );
    const info = JSON.parse(d(['inspect', expected.id]))[0];
    const port = assertOwnedContainer(info, expected);
    evidence.resource = {
      container: expected.id,
      name: expected.name,
      volume: expected.volume,
      image: expected.image,
      host: '127.0.0.1',
      port,
    };
    save();
    const deadline = Date.now() + 45000;
    while (true) {
      const ready = spawnSync(
        docker,
        [
          ...dockerContext,
          'exec',
          expected.id,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'review_test',
          '-d',
          'tbpsr_test',
        ],
        { env, windowsHide: true, stdio: 'ignore' },
      );
      if (ready.status === 0) break;
      if (Date.now() > deadline) throw new Error('PostgreSQL uji tidak siap dalam 45 detik.');
      await new Promise((done) => setTimeout(done, 250));
    }
    const sql = (database, query) =>
      d([
        'exec',
        expected.id,
        'psql',
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'review_test',
        '-d',
        database,
        '-Atc',
        query,
      ]);
    const suffix = randomBytes(5).toString('hex');
    const databases = ['tbpsr_test', `customer_1a2_${suffix}`, `pricing_test_${suffix}`];
    if (args[0] === '--runtime') databases.push('tbpsr');
    for (const database of databases.slice(1))
      d(['exec', expected.id, 'createdb', '-U', 'review_test', database]);
    evidence.databases = databases;
    const databaseUrl = (name) => `postgresql://review_test:${password}@127.0.0.1:${port}/${name}`;
    const sourceIdentity = sql(
      'tbpsr_test',
      "SELECT current_database(),current_setting('server_version')",
    );
    if (!sourceIdentity.startsWith('tbpsr_test|17.9'))
      throw new Error('Database uji bukan PostgreSQL 17.9 yang diharapkan.');
    for (const database of databases) {
      const release = command(
        process.execPath,
        ['node_modules/tsx/dist/cli.mjs', 'packages/database/src/cli.ts', 'release'],
        { env: { ...env, DATABASE_URL: databaseUrl(database) }, label: 'release-terisolasi' },
      );
      writeFileSync(join(output, `${database}-release.log`), redact(release));
      if (Number(sql(database, 'SELECT count(*) FROM companies')) !== 0)
        throw new Error('Database bersih berisi data usaha sebelum fixture.');
    }
    evidence.checks.push({ name: 'Migration bersih tanpa data usaha', result: 'PASS' });
    if (args[0] === '--runtime') {
      // These ports belong only to this synthetic harness; existing listeners abort startup.
      for (const directory of [root, join(root, 'apps/operations-web')])
        if (
          (await import('node:fs'))
            .readdirSync(directory)
            .some((name) => /^\.env(?:$|\.)/.test(name) && name !== '.env.example')
        )
          throw new Error('Konfigurasi noncontoh terdeteksi; runtime sintetis diblokir.');
      const { createServer } = await import('node:net');
      for (const runtimePort of [13000, 14000]) {
        const probe = createServer();
        await new Promise((done, reject) => {
          probe.once('error', reject);
          probe.listen(runtimePort, '127.0.0.1', done);
        });
        await new Promise((done) => probe.close(done));
      }
      runtimeWeb = spawn(
        process.execPath,
        [
          'apps/operations-web/node_modules/next/dist/bin/next',
          'start',
          'apps/operations-web',
          '--hostname',
          '127.0.0.1',
          '--port',
          '13000',
        ],
        {
          cwd: root,
          env: { ...env, NODE_ENV: 'production', INTERNAL_API_BASE: 'http://127.0.0.1:14000' },
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'ignore'],
        },
      );
      const deadline = Date.now() + 45000;
      while (true) {
        if (runtimeWeb.exitCode !== null) throw new Error('Server runtime sintetis gagal dimulai.');
        const ready = await fetch('http://127.0.0.1:13000/login').catch(() => null);
        if (ready?.ok) break;
        if (Date.now() > deadline) throw new Error('Server runtime sintetis belum siap.');
        await new Promise((done) => setTimeout(done, 250));
      }
    }
    const testOutput = join(output, 'native-tests.json');
    const response = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        '--no-file-parallelism',
        '--maxWorkers=1',
        '--reporter=default',
        '--reporter=json',
        `--outputFile=${testOutput}`,
        ...files,
      ],
      {
        cwd: root,
        env: {
          ...env,
          DATABASE_URL: databaseUrl(databases[0]),
          RUN_POSTGRES_INTEGRATION: 'true',
          CUSTOMER_TEST_DATABASE_URL: databaseUrl(databases[1]),
          CUSTOMER_TEST_DISPOSABLE: 'true',
          PRICING_TEST_DATABASE_URL: databaseUrl(databases[2]),
          PRICING_TEST_DISPOSABLE: 'true',
          LOCAL_REVIEW_PUBLIC_OUTPUT: output,
          ...browserEnvironment(env),
          ...(args[0] === '--runtime'
            ? {
                UAT_POSTGRES_URL: databaseUrl('tbpsr'),
                CUSTOMER_REVIEWER_TEST_DISPOSABLE: 'true',
                RUN_UAT_CLI: 'true',
                RUN_UAT_BROWSER: 'true',
              }
            : {}),
        },
        windowsHide: true,
        encoding: 'utf8',
        timeout: 900000,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    writeFileSync(
      join(output, 'native-tests.log'),
      redact((response.stdout ?? '') + (response.stderr ?? '')),
    );
    const results = existsSync(testOutput) ? JSON.parse(readFileSync(testOutput, 'utf8')) : null;
    // Test evidence is synthetic. Redact a failing connection message before preserving it.
    if (existsSync(testOutput)) writeFileSync(testOutput, redact(readFileSync(testOutput, 'utf8')));
    const testsPassed =
      response.status === 0 && results?.success === true && results.numPendingTests === 0;
    evidence.native = {
      result: testsPassed ? 'PASS' : 'FAIL',
      exit_code: response.status,
      passed: results?.numPassedTests,
      failed: results?.numFailedTests,
      skipped: results?.numPendingTests,
      files,
    };
    console.log(
      `Pengujian native: ${evidence.native.passed ?? 0} lulus, ${evidence.native.failed ?? 0} gagal, ${evidence.native.skipped ?? 0} dilewati.`,
    );
    for (const suite of results?.testResults ?? [])
      for (const test of suite.assertionResults ?? [])
        if (test.status === 'failed') {
          const firstLine = redact(
            test.failureMessages?.[0]?.split('\n')[0] ?? 'Detail tersimpan lokal',
          ).slice(0, 240);
          const message =
            /PRIVATE KEY|Bearer |(?:password|cookie|token|secret)[_":=]|eyJ[A-Za-z0-9_-]{15,}\./i.test(
              firstLine,
            )
              ? 'Detail sensitif tidak ditampilkan; periksa bukti lokal terisolasi.'
              : firstLine;
          console.log(`Kasus gagal: ${test.fullName ?? test.title}; ${message}`);
        }
    save();
    // Backup and restore every synthetic database, including failed-run evidence.
    const snapshot = (database) => {
      const tables = sql(
        database,
        "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
      )
        .split('\n')
        .filter(Boolean);
      // One database statement captures every table consistently and avoids hundreds of Docker round trips.
      const selects = tables.map((table) => {
        if (!/^[a-z_]+$/.test(table)) throw new Error('Nama tabel tidak sah.');
        return `SELECT '${table}' table_name,count(*)::text count,COALESCE(json_agg(row_to_json(t)::text ORDER BY row_to_json(t)::text COLLATE "C"),'[]'::json)::text contents FROM public."${table}" t`;
      });
      const records = JSON.parse(
        sql(
          database,
          `SELECT json_agg(r ORDER BY r.table_name)::text FROM (${selects.join(' UNION ALL ')}) r`,
        ),
      );
      return Object.fromEntries(
        records.map((record) => [
          record.table_name,
          { count: Number(record.count), sha256: hash(record.contents) },
        ]),
      );
    };
    evidence.recovery = [];
    for (const [index, database] of databases.entries()) {
      const before = snapshot(database);
      const recovery = `review_restore_${suffix}_${index}`;
      const archive = `/tmp/review-${suffix}-${index}.dump`;
      const archiveLocal = join(output, `${database}.dump`);
      d([
        'exec',
        expected.id,
        'pg_dump',
        '-U',
        'review_test',
        '-d',
        database,
        '--format=custom',
        '--file',
        archive,
      ]);
      d(['cp', `${expected.id}:${archive}`, archiveLocal]);
      const bytes = readFileSync(archiveLocal);
      if (bytes.subarray(0, 5).toString() !== 'PGDMP') throw new Error('Arsip backup tidak sah.');
      const start = Date.now();
      d(['exec', expected.id, 'createdb', '-U', 'review_test', recovery]);
      d([
        'exec',
        expected.id,
        'pg_restore',
        '-U',
        'review_test',
        '--exit-on-error',
        '--dbname',
        recovery,
        archive,
      ]);
      command(
        process.execPath,
        ['node_modules/tsx/dist/cli.mjs', 'packages/database/src/cli.ts', 'verify'],
        { env: { ...env, DATABASE_URL: databaseUrl(recovery) }, label: 'verifikasi-pemulihan' },
      );
      const after = snapshot(recovery);
      const mismatches = Object.keys(before).filter(
        (table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]),
      );
      if (Object.keys(before).length !== Object.keys(after).length || mismatches.length)
        throw new Error('Data hasil pemulihan berbeda dari sumber sintetis.');
      const sourceAfter = snapshot(database);
      if (JSON.stringify(before) !== JSON.stringify(sourceAfter))
        throw new Error('Sumber berubah selama latihan pemulihan.');
      const record = {
        source: database,
        target: recovery,
        result: 'PASS',
        archive: `${database}.dump`,
        archive_sha256: hash(bytes),
        archive_bytes: bytes.length,
        elapsed_ms: Date.now() - start,
        extension: sql(recovery, "SELECT extversion FROM pg_extension WHERE extname='btree_gist'"),
        migration_count: Number(sql(recovery, 'SELECT count(*) FROM schema_migrations')),
        table_fingerprints: after,
        mismatches,
        source_unchanged: true,
      };
      if (!record.extension) throw new Error('Ekstensi btree_gist tidak pulih.');
      evidence.recovery.push(record);
      console.log(
        `Pemulihan ${database}: ${Object.keys(after).length} tabel cocok; ${record.migration_count} migration terverifikasi.`,
      );
      save();
    }
    const sourceMismatches = Object.entries(evidence.source)
      .filter(
        ([path, sha]) =>
          !existsSync(join(root, path)) || hash(readFileSync(join(root, path))) !== sha,
      )
      .map(([path]) => path);
    evidence.source_mismatches = sourceMismatches;
    evidence.result = testsPassed && sourceMismatches.length === 0 ? 'PASS' : 'FAIL';
  } catch (error) {
    evidence.error = redact(error.message);
    console.error(evidence.error);
  } finally {
    try {
      await stopRuntimeWeb();
      if (runtimeWeb) evidence.cleanup.runtime_web_stopped = true;
    } catch (error) {
      evidence.cleanup.runtime_web_error = redact(error.message);
      evidence.result = 'FAIL';
    }
    // Never remove by broad name/prefix: require exact identity, labels, image, volume and loopback binding.
    try {
      if (expected.id) {
        assertOwnedContainer(JSON.parse(d(['inspect', expected.id]))[0], expected);
        d(['rm', '--force', expected.id]);
        evidence.cleanup.container_removed = true;
      }
      if (createdVolume) {
        assertOwnedVolume(JSON.parse(d(['volume', 'inspect', expected.volume]))[0], expected);
        d(['volume', 'rm', expected.volume]);
        evidence.cleanup.volume_removed = true;
      }
    } catch (error) {
      evidence.cleanup.error = redact(error.message);
      evidence.result = 'FAIL';
    }
    evidence.finished_at = new Date().toISOString();
    save();
    console.log(`Bukti: ${join(output, 'evidence.json')}`);
  }
  if (evidence.result !== 'PASS') process.exitCode = 1;
  return evidence;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
