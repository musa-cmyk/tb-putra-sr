import type { Database } from '@tbpsr/database';
import {
  DemoFilesRuntime,
  type DemoSalesFileTarget,
} from '../migration-demo/demo-files.runtime.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { AppError } from '../../common/contracts.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { CLAM_IMAGE } from '../migration-demo/demo-files.runtime.js';

interface OwnedScan {
  id: string;
  running: boolean;
  exitCode: number;
  source: string;
}

export class SalesFilesRuntime extends DemoFilesRuntime {
  async ownedScans(
    key: string,
    expected: { sha256: string; byte_size: number },
  ): Promise<OwnedScan[]> {
    await this.get(key, expected); // Validasi hash, namespace dan symlink sebelum inspeksi.
    const exec = promisify(execFile);
    const command = async (args: string[]) => {
      try {
        return (
          await exec(
            this.docker,
            [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args],
            { windowsHide: true, timeout: 15000, maxBuffer: 524288 },
          )
        ).stdout;
      } catch {
        throw new AppError(
          503,
          'DEPENDENCY_UNAVAILABLE',
          'Status scanner belum dapat diverifikasi.',
        );
      }
    };
    const source = join(this.root, ...key.split('/')).replaceAll('\\', '/');
    const normalize = (value: string) =>
      process.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value;
    const dockerSource = source.replace(
      /^([A-Za-z]):/,
      (_all: string, drive: string) => '/run/desktop/mnt/host/' + drive.toLowerCase(),
    );
    const ids = (
      await command([
        'ps',
        '-a',
        '--filter',
        'label=tbpsr.purpose=demo-scanner',
        '--filter',
        'label=tbpsr.review-run=' + this.run,
        '--format',
        '{{.ID}}',
      ])
    )
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    const scans: OwnedScan[] = [];
    for (const id of ids) {
      if (!/^[a-f0-9]{12,64}$/.test(id))
        throw new AppError(409, 'STATE_CONFLICT', 'Identitas scanner tidak sah.');
      const info = JSON.parse(
        await command([
          'inspect',
          id,
          '--format',
          '{"id":{{json .Id}},"image":{{json .Config.Image}},"run":{{json (index .Config.Labels "tbpsr.review-run")}},"purpose":{{json (index .Config.Labels "tbpsr.purpose")}},"running":{{.State.Running}},"exitCode":{{.State.ExitCode}},"network":{{json .HostConfig.NetworkMode}},"memory":{{.HostConfig.Memory}},"readOnly":{{.HostConfig.ReadonlyRootfs}},"mounts":{{json .Mounts}}}',
        ]),
      ) as {
        id: string;
        image: string;
        run: string;
        purpose: string;
        running: boolean;
        exitCode: number;
        network: string;
        memory: number;
        readOnly: boolean;
        mounts: { Type: string; Source: string; Name?: string; Destination: string; RW: boolean }[];
      };
      const input = info.mounts.find((m) => m.Destination === '/source.bin');
      if (!input || ![normalize(source), normalize(dockerSource)].includes(normalize(input.Source)))
        continue;
      if (
        info.run !== this.run ||
        info.purpose !== 'demo-scanner' ||
        info.image !== CLAM_IMAGE ||
        info.network !== 'none' ||
        info.memory !== 4 * 1024 ** 3 ||
        !info.readOnly ||
        input.Type !== 'bind' ||
        input.RW ||
        !info.mounts.some(
          (m) =>
            m.Type === 'volume' &&
            m.Name === this.volume &&
            m.Destination === '/var/lib/clamav' &&
            !m.RW,
        )
      )
        throw new AppError(409, 'STATE_CONFLICT', 'Ownership scanner tidak cocok.');
      scans.push({
        id: info.id,
        running: info.running,
        exitCode: info.exitCode,
        source: input.Source,
      });
    }
    return scans;
  }
  async assertScanStopped(key: string, expected: { sha256: string; byte_size: number }) {
    const scans = await this.ownedScans(key, expected);
    if (scans.some((scan) => scan.running))
      throw new AppError(409, 'STATE_CONFLICT', 'Scanner terkait masih aktif; recovery ditolak.');
    return scans;
  }
  override async get(key: string, expected: { sha256: string; byte_size: number }) {
    try {
      return await super.get(key, expected);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Bytes lampiran belum tersedia atau belum dipulihkan.',
        );
      throw error;
    }
  }
  constructor(target?: DemoSalesFileTarget) {
    super('SALES', target);
  }
  static async verifiedDemo(db: Database, address: string, run: string, volume: string) {
    await SalesDraftRuntime.verifiedDemo(db, address, run);
    const runtime = new SalesFilesRuntime({ address, run, volume });
    runtime.assertEnabled();
    return runtime;
  }
}
