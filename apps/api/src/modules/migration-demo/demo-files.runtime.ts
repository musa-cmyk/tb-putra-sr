import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { mkdir, lstat, readFile, open, realpath } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppError } from '../../common/contracts.js';
import { digest, MAX_SOURCE_BYTES } from './migration.schemas.js';
import { assertDemoScanCapacity } from './demo-resource-guard.js';
import { verifyDemoPng } from '../files-reporting/demo-png.js';

const exec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const DEMO_FILE_PURPOSE = Symbol('DEMO_FILE_PURPOSE');
export const DEMO_SALES_FILE_TARGET = Symbol('DEMO_SALES_FILE_TARGET');
export interface DemoSalesFileTarget {
  run: string;
  address: string;
  volume: string;
}
export const CLAM_IMAGE =
  'clamav/clamav@sha256:705e0723f02fc13bf6e5e8a8e13a8c44420acf5e7ed06dfa2197081da00c7a73';
export interface ScanEvidence {
  provider: 'ClamAV';
  engine_version: '1.5.4';
  definition_version: string;
  definition_built_at: string;
  scanned_at: string;
  sha256: string;
  byte_size: number;
  mime_type: string;
  result: 'CLEAN';
}

@Injectable()
export class DemoFilesRuntime {
  // Ini capability fixture berumur pendek, bukan credential bisnis/akses permanen.
  private readonly capabilityKey: Buffer | null;
  private scanning = false;
  readonly enabled: boolean;
  readonly root: string;
  readonly docker: string;
  readonly volume: string;
  readonly run: string;
  constructor(
    @Optional() @Inject(DEMO_FILE_PURPOSE) readonly purpose?: 'STOCK' | 'SALES',
    @Optional() @Inject(DEMO_SALES_FILE_TARGET) target?: DemoSalesFileTarget,
  ) {
    const prefix =
      purpose === 'SALES'
        ? 'pricing_test_local024_'
        : purpose === 'STOCK'
          ? 'tbpsr_demo_stock_'
          : 'tbpsr_demo_import_';
    this.run =
      (purpose === 'SALES'
        ? target?.run
        : purpose === 'STOCK'
          ? process.env.TBPSR_DEMO_STOCK_RUN
          : process.env.TBPSR_DEMO_IMPORT_RUN) ?? '';
    const db = purpose === 'SALES' ? target?.address : process.env.DATABASE_URL;
    let database = '',
      host = '';
    try {
      if (db) {
        const url = new URL(db);
        database = url.pathname.slice(1);
        host = url.hostname;
      }
    } catch {
      /* Tidak mencetak URL/credential */
    }
    this.enabled =
      process.env.NODE_ENV === 'test' &&
      (purpose !== 'SALES' || target !== undefined) &&
      /^[a-z0-9_-]{8,80}$/.test(this.run) &&
      new RegExp('^' + prefix + '[a-z0-9_]+$').test(database) &&
      database === prefix + this.run &&
      ['127.0.0.1', 'localhost', '::1'].includes(host);
    this.root = resolve(
      process.cwd(),
      '.local',
      purpose === 'SALES' ? 'demo-sales-files' : purpose === 'STOCK' ? 'demo-stock' : 'demo-import',
      this.run || 'disabled',
      'objects',
    );
    this.docker =
      process.env.LOCAL_REVIEW_DOCKER ??
      (process.platform === 'win32'
        ? join(
            process.env.LOCALAPPDATA ?? 'C:/Users/LENOVO/AppData/Local',
            'Programs/DockerDesktop/resources/bin/docker.exe',
          )
        : 'docker');
    this.volume = (purpose === 'SALES' ? target?.volume : process.env.TBPSR_DEMO_CLAM_VOLUME) ?? '';
    this.capabilityKey = this.enabled ? randomBytes(32) : null;
  }
  assertEnabled() {
    if (!this.enabled || !/^tbpsr_demo_clamav_[a-z0-9_]+$/.test(this.volume))
      throw new AppError(409, 'STATE_CONFLICT', 'DEMO file terisolasi belum dikonfigurasi');
  }
  key(company: string, id: string) {
    if (!UUID.test(company) || !UUID.test(id))
      throw AppError.validation('file', 'INVALID_KEY', 'Key file tidak sah');
    return company.toLowerCase() + '/' + id.toLowerCase() + '.blob';
  }
  private async path(key: string) {
    this.assertEnabled();
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.blob$/.test(key))
      throw AppError.validation('file', 'INVALID_KEY', 'Key file tidak sah');
    await mkdir(this.root, { recursive: true });
    const base = await realpath(this.root);
    if ((await lstat(this.root)).isSymbolicLink() || base !== this.root)
      throw new AppError(409, 'STATE_CONFLICT', 'Namespace privat berubah');
    const file = resolve(base, key);
    if (!file.startsWith(base + sep))
      throw new AppError(409, 'STATE_CONFLICT', 'Namespace file tidak sah');
    const parent = join(base, key.split('/')[0]!);
    await mkdir(parent, { recursive: true });
    if ((await lstat(parent)).isSymbolicLink() || (await realpath(parent)) !== parent)
      throw new AppError(409, 'STATE_CONFLICT', 'Namespace file berubah');
    return file;
  }
  async put(key: string, bytes: Uint8Array, expected: { sha256: string; byte_size: number }) {
    if (
      bytes.byteLength !== expected.byte_size ||
      bytes.byteLength > MAX_SOURCE_BYTES ||
      digest(bytes) !== expected.sha256
    )
      throw AppError.validation('file', 'HASH_SIZE_MISMATCH', 'Bytes sumber tidak cocok');
    const path = await this.path(key);
    let handle;
    try {
      handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const old = await this.get(key, expected);
      return { sha256: digest(old), byte_size: old.byteLength };
    }
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    return { sha256: expected.sha256, byte_size: bytes.byteLength };
  }
  async get(key: string, expected: { sha256: string; byte_size: number }) {
    const path = await this.path(key);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SOURCE_BYTES)
      throw new AppError(409, 'STATE_CONFLICT', 'Object sumber tidak sah');
    const bytes = await readFile(path);
    if (bytes.length !== expected.byte_size || digest(bytes) !== expected.sha256)
      throw new AppError(409, 'STATE_CONFLICT', 'Object sumber berubah');
    return bytes;
  }
  capability(kind: 'upload' | 'download', company: string, id: string, actor: string) {
    this.assertEnabled();
    const until = Date.now() + 300_000;
    const message = [kind, company, id, actor, until].join('|');
    return {
      until,
      signature: createHmac('sha256', this.capabilityKey!).update(message).digest('hex'),
    };
  }
  verifyCapability(
    kind: 'upload' | 'download',
    company: string,
    id: string,
    actor: string,
    until: number,
    signature: string,
  ) {
    this.assertEnabled();
    if (
      !Number.isSafeInteger(until) ||
      until < Date.now() ||
      until > Date.now() + 300_000 ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      throw new AppError(403, 'FORBIDDEN', 'Instruksi file tidak lagi sah');
    const expected = createHmac('sha256', this.capabilityKey!)
      .update([kind, company, id, actor, until].join('|'))
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
      throw new AppError(403, 'FORBIDDEN', 'Instruksi file tidak sah');
  }
  private command(args: string[], timeout = 30_000) {
    return exec(
      this.docker,
      [...(process.platform === 'win32' ? ['--context', 'desktop-linux'] : []), ...args],
      { timeout, maxBuffer: 256 * 1024, windowsHide: true },
    );
  }
  async scan(
    key: string,
    expected: { sha256: string; byte_size: number },
    mime: 'application/json' | 'text/csv' | 'image/png',
  ): Promise<ScanEvidence> {
    this.assertEnabled();
    if (this.scanning)
      throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Pemindai sedang digunakan');
    this.scanning = true;
    try {
      await this.assertScanCapacity();
      const bytes = await this.get(key, expected),
        file = await this.path(key);
      const volume = await this.command([
        'volume',
        'inspect',
        this.volume,
        '--format',
        '{{index .Labels "tbpsr.purpose"}}',
      ]);
      if (volume.stdout.trim() !== 'demo-scanner') throw new Error('volume');
      const name =
        (this.purpose === 'SALES'
          ? 'tbpsr-demo-sales-scan-'
          : this.purpose === 'STOCK'
            ? 'tbpsr-demo-stock-scan-'
            : 'tbpsr-demo-import-scan-') + randomUUID();
      const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '100:101';
      const script =
        'export LC_ALL=C TZ=UTC; clamscan --version || exit 2; daily=/var/lib/clamav/daily.cld; [ -f "$daily" ] || daily=/var/lib/clamav/daily.cvd; info=$(sigtool --info "$daily") || exit 2; printf "%s\\n" "$info"; built=$(printf "%s\\n" "$info" | sed -n "s/^Build time: //p"); stamp=$(date -u -D "%d %b %Y %H:%M %z" -d "$built" +%s) || exit 2; age=$(( $(date +%s) - stamp )); [ "$age" -ge 0 ] && [ "$age" -le 86400 ] || exit 2; clamscan --alert-exceeds-max=yes --max-filesize=1M --max-scansize=2M --max-recursion=4 /source.bin';
      let output;
      try {
        output = await this.command(
          [
            'run',
            '--pull',
            'never',
            '--name',
            name,
            '--label',
            'tbpsr.purpose=demo-scanner',
            '--label',
            'tbpsr.review-run=' + this.run,
            '--user',
            uid,
            '--network',
            'none',
            '--read-only',
            '--cap-drop',
            'ALL',
            '--memory',
            '4g',
            '--cpus',
            '1',
            '--mount',
            `type=volume,source=${this.volume},target=/var/lib/clamav,readonly`,
            '--mount',
            `type=bind,source=${file},target=/source.bin,readonly`,
            '--tmpfs',
            '/tmp:rw,noexec,nosuid,size=64m',
            '--entrypoint',
            'sh',
            CLAM_IMAGE,
            '-c',
            script,
          ],
          90_000,
        );
      } catch (error) {
        // Hanya menghentikan container milik invocation ini; tidak rm/prune.
        const owned = await this.command([
          'inspect',
          name,
          '--format',
          '{{index .Config.Labels "tbpsr.review-run"}}',
        ]).catch(() => null);
        if (owned?.stdout.trim() === this.run)
          await this.command(['stop', '--time', '2', name], 10_000).catch(() => null);
        const code = (error as { code?: unknown }).code;
        if (code === 1)
          throw AppError.validation('file', 'SCAN_REJECTED', 'Pemindai menolak sumber');
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Pemeriksaan sumber belum tersedia');
      }
      const version = /ClamAV 1\.5\.4\/(\d+)\//.exec(output.stdout);
      const built = /Build time: (.+)/.exec(output.stdout);
      const timestamp = built ? new Date(built[1]!) : new Date(NaN);
      const age = Date.now() - timestamp.getTime();
      if (
        !version ||
        !Number.isFinite(age) ||
        age < 0 ||
        age > 86_400_000 ||
        !output.stdout.includes('Verification OK.') ||
        !/Scanned files:\s+1\b/.test(output.stdout) ||
        !/Infected files:\s+0\b/.test(output.stdout) ||
        !output.stdout.includes('/source.bin: OK') ||
        /WARNING|ERROR|Skipped/i.test(output.stderr + output.stdout)
      )
        throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Definisi atau hasil pemindai belum sah');
      await this.get(key, expected);
      if (this.purpose === 'SALES') {
        if (mime !== 'image/png')
          throw AppError.validation('file', 'MIME_REJECTED', 'PNG diperlukan.');
        verifyDemoPng(bytes);
        return {
          provider: 'ClamAV',
          engine_version: '1.5.4',
          definition_version: version[1]!,
          definition_built_at: timestamp.toISOString(),
          scanned_at: new Date().toISOString(),
          sha256: expected.sha256,
          byte_size: expected.byte_size,
          mime_type: mime,
          result: 'CLEAN',
        };
      }
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw AppError.validation('file', 'INVALID_UTF8', 'Encoding file tidak sah');
      }
      if (
        text.charCodeAt(0) === 0xfeff ||
        text.includes('\0') ||
        (mime === 'application/json'
          ? !/^\s*\{/.test(text)
          : !text.startsWith(
              this.purpose === 'STOCK'
                ? '"record_type","report_code",'
                : '"row_ref","entity_type",',
            )) ||
        (this.purpose === 'STOCK' && mime !== 'text/csv')
      )
        throw AppError.validation('file', 'MIME_REJECTED', 'MIME sumber tidak cocok');
      return {
        provider: 'ClamAV',
        engine_version: '1.5.4',
        definition_version: version[1]!,
        definition_built_at: timestamp.toISOString(),
        scanned_at: new Date().toISOString(),
        sha256: expected.sha256,
        byte_size: expected.byte_size,
        mime_type: mime,
        result: 'CLEAN',
      };
    } finally {
      this.scanning = false;
    }
  }
  protected async assertScanCapacity() {
    await assertDemoScanCapacity();
  }
}
