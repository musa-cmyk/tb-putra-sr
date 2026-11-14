import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import type { InventoryReconciliationRuntime } from './reconciliation.runtime.js';
import { aud01LocalTarget } from './reconciliation-local-adapters.js';
import type {
  Aud01PrivateFilesystemDriver,
  Aud01ContainerDriver,
  Aud01LocalTarget,
  PrivateRootLease,
  PrivateFileLease,
  OwnedContainer,
  PostgresSpec,
  ScannerSpec,
  ScannerReceipt,
} from './reconciliation-local-adapters.js';
import { stable } from './reconciliation.schemas.js';

// Supplied by the owned lab launcher over inherited private pipes, never a URL,
// browser body, saved receipt or a self-asserted HTTP caller. No spawn here.
export interface Aud01OwnedNativeChannel {
  assertOwnership(): void;
  exchange(request: unknown, timeoutMs: number): Promise<unknown>;
}
export interface Aud01NativeSessionBinding {
  run: string;
  profileHash: string;
  session: string;
  workDeadlineMs: number;
  cleanupDeadlineMs: number;
}
const sessionBinding = z
  .object({
    run: z.string().regex(/^\d{17}_[a-f0-9]{6}$/),
    profileHash: z.string().regex(/^[a-f0-9]{64}$/),
    session: z.string().uuid(),
    workDeadlineMs: z.number().int().safe(),
    cleanupDeadlineMs: z.number().int().safe(),
  })
  .strict();
const ownedContainer = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    name: z.string().max(200),
    image: z.string().max(200),
    run: z.string().max(80),
    purpose: z.literal('aud01-inventory'),
    running: z.boolean(),
    exitCode: z.number().int().nullable(),
    forced: z.boolean().nullable(),
    dataVolume: z.string().nullable(),
  })
  .strict();
const lease = z.object({ id: z.number().int().positive() }).strict();
const reject = (): never => {
  throw new AppError(409, 'NATIVE_CHANNEL_UNVERIFIED', 'Bukti kanal lab belum sah');
};

/** Concrete client of aud01_native_session.py; no permissive transport default. */
export class Aud01NativePorts implements Aud01PrivateFilesystemDriver, Aud01ContainerDriver {
  private sequence = 0;
  private busy = false;
  private uncertain = false;
  private readonly binding?: Aud01NativeSessionBinding;
  constructor(
    readonly runtime: InventoryReconciliationRuntime,
    readonly target: Aud01LocalTarget,
    readonly channel?: Aud01OwnedNativeChannel,
    binding?: Aud01NativeSessionBinding,
    readonly clock: () => number = Date.now,
  ) {
    if (stable(target) !== stable(aud01LocalTarget(target.run))) reject();
    this.target = Object.freeze(structuredClone(target));
    if (binding) {
      const b = sessionBinding.parse(binding);
      if (
        b.run !== target.run ||
        b.cleanupDeadlineMs <= b.workDeadlineMs ||
        b.cleanupDeadlineMs - b.workDeadlineMs > 120000
      )
        reject();
      this.binding = Object.freeze(b);
    }
  }
  configured() {
    try {
      this.runtime.assertEnabled();
      this.channel?.assertOwnership();
      return (
        !!this.binding &&
        !!this.channel &&
        !this.uncertain &&
        this.clock() < this.binding.workDeadlineMs
      );
    } catch {
      return false;
    }
  }
  private async call(op: string, args: unknown, cleanup = false, maxMs = 30000): Promise<unknown> {
    if (!this.binding || !this.channel || this.busy || (!cleanup && this.uncertain))
      return reject();
    if (!cleanup) this.runtime.assertEnabled();
    this.channel.assertOwnership();
    const b = this.binding,
      now = this.clock(),
      timeout = Math.min(maxMs, (cleanup ? b.cleanupDeadlineMs : b.workDeadlineMs) - now);
    if (!Number.isSafeInteger(timeout) || timeout <= 0) return reject();
    const request = {
      run: b.run,
      profileHash: b.profileHash,
      session: b.session,
      sequence: ++this.sequence,
      op,
      args,
    };
    if (Buffer.byteLength(JSON.stringify(request)) > 1500000) return reject();
    this.busy = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        this.channel.exchange(request, timeout),
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(new Error('native timeout')), timeout);
          timer.unref();
        }),
      ]);
      const response = z
        .object({
          run: z.literal(b.run),
          profileHash: z.literal(b.profileHash),
          session: z.literal(b.session),
          sequence: z.literal(this.sequence),
          ok: z.boolean(),
          value: z.unknown().optional(),
          error: z
            .object({
              stage: z.string().regex(/^[A-Z0-9_]{1,64}$/),
              type: z.string().max(64),
              code: z.number().int(),
            })
            .strict()
            .optional(),
        })
        .strict()
        .parse(raw);
      if (!response.ok) throw new AppError(409, 'NATIVE_OPERATION_REJECTED', 'Operasi lab ditahan');
      return response.value;
    } catch (error) {
      // Unknown transport outcome is never automatically retried/re-sequenced.
      this.uncertain = true;
      if (error instanceof AppError) throw error;
      return reject();
    } finally {
      if (timer) clearTimeout(timer);
      this.busy = false;
    }
  }
  async openCheckedRoot(root: string): Promise<PrivateRootLease> {
    if (root !== this.target.privateRoot) return reject();
    const { id } = lease.parse(await this.call('root.open', { root }));
    return {
      assertBound: async (expected) => {
        await this.call('root.assert', { id, root: expected });
      },
      open: async (relative, mode): Promise<PrivateFileLease> => {
        const f = z
          .object({ id: z.number().int().positive(), nativePath: z.string().max(32767) })
          .strict()
          .parse(await this.call('file.open', { rootId: id, relative, mode }));
        return {
          nativePath: f.nativePath,
          assertStable: async () => {
            await this.call('file.assert', { id: f.id });
          },
          readBounded: async (maximum) => {
            if (!Number.isSafeInteger(maximum) || maximum <= 0 || maximum > 1048577)
              return reject();
            const r = z
              .object({ base64: z.string().max(1398104) })
              .strict()
              .parse(await this.call('file.read', { id: f.id, maximum }));
            const bytes = Buffer.from(r.base64, 'base64');
            if (bytes.byteLength > maximum || bytes.toString('base64') !== r.base64)
              return reject();
            return bytes;
          },
          writeNew: async (bytes) => {
            if (!bytes.byteLength || bytes.byteLength > 1048576) return reject();
            await this.call('file.write', {
              id: f.id,
              base64: Buffer.from(bytes).toString('base64'),
            });
          },
          sync: async () => {
            await this.call('file.sync', { id: f.id });
          },
          close: async () => {
            await this.call('file.close', { id: f.id }, true);
          },
        };
      },
      close: async () => {
        await this.call('root.close', { id }, true);
      },
    };
  }
  async startPostgres(spec: PostgresSpec): Promise<OwnedContainer> {
    return ownedContainer.parse(await this.call('pg.start', { spec }, false, spec.timeoutMs));
  }
  async scan(spec: ScannerSpec): Promise<ScannerReceipt> {
    return z
      .object({
        container: ownedContainer,
        stdout: z.string().max(262144),
        stderr: z.string().max(262144),
        receiptId: z.string().uuid(),
        detectedMime: z.string().max(80),
      })
      .strict()
      .parse(await this.call('scanner.scan', { spec }, false, spec.timeoutMs));
  }
  async inspect(id: string, timeoutMs: number): Promise<OwnedContainer | null> {
    return ownedContainer
      .nullable()
      .parse(await this.call('container.inspect', { id, timeoutMs }, true, timeoutMs));
  }
  async stop(id: string, grace: number, timeoutMs: number): Promise<{ forced: boolean | null }> {
    return z
      .object({ forced: z.boolean().nullable() })
      .strict()
      .parse(await this.call('container.stop', { id, grace, timeoutMs }, true, timeoutMs));
  }
  async postgresShutdownEvidence(id: string, timeoutMs: number) {
    return z
      .object({ controlClean: z.boolean(), portClosed: z.boolean().nullable() })
      .strict()
      .parse(await this.call('pg.control', { id, timeoutMs }, true, timeoutMs));
  }
  async closeSession() {
    return this.call('session.close', {}, true);
  }
}
