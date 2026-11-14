import { cp, mkdir, copyFile, symlink, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const development = process.argv[2] === '--prepare-dev';
if (process.argv.length !== (development ? 3 : 2)) throw Error('Build hanya dari workspace ini.');
const output = join(
  root,
  '.local',
  'pos-operations-build',
  new Date().toISOString().replace(/\D/g, ''),
);
const app = join(output, 'apps', 'operations-web');
await mkdir(app, { recursive: true });
// Salinan sumber saja: tidak mengambil .env, .next, secrets atau WIP generated file.
await cp(join(root, 'apps/operations-web/app'), join(app, 'app'), { recursive: true });
for (const file of ['next.config.ts', 'package.json', 'proxy.ts', 'tsconfig.json'])
  await copyFile(join(root, 'apps/operations-web', file), join(app, file));
await copyFile(join(root, 'tsconfig.base.json'), join(output, 'tsconfig.base.json'));
await symlink(
  join(root, 'node_modules'),
  join(output, 'node_modules'),
  process.platform === 'win32' ? 'junction' : 'dir',
);
await symlink(
  join(root, 'packages'),
  join(output, 'packages'),
  process.platform === 'win32' ? 'junction' : 'dir',
);
await symlink(
  join(root, 'apps/operations-web/node_modules'),
  join(app, 'node_modules'),
  process.platform === 'win32' ? 'junction' : 'dir',
);
if (development) {
  await writeFile(
    join(root, '.local/pos-operations-build-current.json'),
    JSON.stringify({ app, output, mode: 'development' }, null, 2),
  );
  console.log(JSON.stringify({ app, output, mode: 'development', result: 'SOURCE_COPY_ONLY' }));
} else {
  const resources = [];
  function capacity(phase, incrementalGiB) {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory;@{available=[long]$m.AvailableBytes;commit=[long]$m.CommittedBytes;limit=[long]$m.CommitLimit;freeD=[long](Get-PSDrive D).Free}|ConvertTo-Json -Compress",
      ],
      { windowsHide: true, encoding: 'utf8', timeout: 15000 },
    );
    if (result.status !== 0) throw Error('Pengukuran kapasitas build gagal.');
    const measured = JSON.parse(result.stdout);
    resources.push({ phase, incrementalGiB, reserveGiB: 1, ...measured });
    if (
      measured.available < (incrementalGiB + 1) * 1024 ** 3 ||
      measured.commit / measured.limit >= 0.9 ||
      measured.freeD < 6 * 1024 ** 3
    )
      throw Error('Kapasitas build tidak cukup.');
  }
  capacity('sebelum-build', 3);
  const env = { ...cleanEnvironment(), NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };
  const child = spawn(
    process.execPath,
    [join(root, 'apps/operations-web/node_modules/next/dist/bin/next'), 'build', app, '--webpack'],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (v) => {
    log += v;
  });
  child.stderr.on('data', (v) => {
    log += v;
  });
  let capacityStopped = false;
  const monitor = setInterval(() => {
    try {
      capacity('build-aktif', 0);
    } catch {
      capacityStopped = true;
      child.kill();
    }
  }, 10000);
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  clearInterval(monitor);
  await writeFile(join(output, 'build-output.txt'), log);
  await writeFile(
    join(output, 'result.json'),
    JSON.stringify({ app, output, code, capacityStopped, resources }, null, 2),
  );
  if (code !== 0 || capacityStopped) process.exitCode = 1;
  else
    await writeFile(
      join(root, '.local/pos-operations-build-current.json'),
      JSON.stringify({ app, output }, null, 2),
    );
  console.log(JSON.stringify({ app, output, code }));
}
