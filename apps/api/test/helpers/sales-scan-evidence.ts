import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function recordSalesScanEvidence(run: string, output: string) {
  const command = (args: string[]) => {
    const result = spawnSync(
      process.env.LOCAL024_DOCKER!,
      ['--context', 'desktop-linux', ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 524288 },
    );
    if (result.status !== 0) throw Error('Bukti container scanner belum dapat dibaca.');
    return result.stdout;
  };
  const ids = command([
    'ps',
    '-a',
    '--filter',
    'label=tbpsr.purpose=demo-scanner',
    '--filter',
    'label=tbpsr.review-run=' + run,
    '--format',
    '{{.ID}}',
  ])
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const evidence = [];
  for (const id of ids) {
    if (!/^[a-f0-9]{12,64}$/.test(id)) throw Error('Identitas scanner tidak sah.');
    const info = JSON.parse(
      command([
        'inspect',
        id,
        '--format',
        '{"id":{{json .Id}},"image":{{json .Config.Image}},"purpose":{{json (index .Config.Labels "tbpsr.purpose")}},"run":{{json (index .Config.Labels "tbpsr.review-run")}},"exitCode":{{.State.ExitCode}},"running":{{.State.Running}},"oomKilled":{{.State.OOMKilled}},"network":{{json .HostConfig.NetworkMode}},"memory":{{.HostConfig.Memory}}}',
      ]),
    ) as {
      id: string;
      image: string;
      purpose: string;
      run: string;
      exitCode: number;
      running: boolean;
      oomKilled: boolean;
      network: string;
      memory: number;
    };
    if (
      info.run !== run ||
      info.purpose !== 'demo-scanner' ||
      !info.image.endsWith(
        '@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73',
      ) ||
      info.running ||
      info.oomKilled ||
      info.exitCode !== 0 ||
      info.network !== 'none' ||
      info.memory !== 4 * 1024 ** 3
    )
      throw Error('Protokol scanner nyata tidak cocok.');
    const logs = command(['logs', id]);
    if (
      !logs.includes('Verification OK.') ||
      !logs.includes('/source.bin: OK') ||
      !/Infected files:\s+0\b/.test(logs)
    )
      throw Error('Log CLEAN scanner tidak lengkap.');
    const file = 'scan-' + id + '.log';
    await writeFile(join(output, file), logs, { flag: 'wx' });
    evidence.push({
      ...info,
      log: file,
      logSha256: createHash('sha256').update(logs).digest('hex'),
    });
  }
  if (!evidence.length) throw Error('Tidak ada scan PNG nyata pada run ini.');
  await writeFile(
    join(output, 'sales-clamav-container-proof.json'),
    JSON.stringify(evidence, null, 2),
  );
  return evidence;
}
