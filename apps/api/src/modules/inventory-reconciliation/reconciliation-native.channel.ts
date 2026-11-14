import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import type { InventoryReconciliationRuntime } from './reconciliation.runtime.js';
import type { Aud01LocalTarget } from './reconciliation-local-adapters.js';
import {
  Aud01NativePorts,
  type Aud01OwnedNativeChannel,
  type Aud01NativeSessionBinding,
} from './reconciliation-native.ports.js';

const MAX_FRAME = 1500000;
const failure = () => new AppError(409, 'OWNED_CHANNEL_FAILED', 'Kanal privat lab dihentikan');
type Envelope = { run: string; profileHash: string; session: string; sequence: number };

/** Inherited streams only: no spawn, socket, filesystem or ambient stdin/stdout. */
export class Aud01InheritedChannel implements Aud01OwnedNativeChannel {
  private closed = false;
  private sequence = 0;
  private pieces: Buffer[] = [];
  private length = 0;
  private pending:
    | {
        envelope: Envelope;
        resolve(value: unknown): void;
        reject(error: Error): void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly owner: () => void,
    private readonly binding: Readonly<Aud01NativeSessionBinding>,
  ) {
    this.binding = Object.freeze(structuredClone(binding));
    this.assertOwnership();
    input.on('data', this.data);
    input.on('end', this.end);
    input.on('error', this.end);
    output.on('error', this.end);
  }
  assertOwnership() {
    if (this.closed || this.input.destroyed || this.output.destroyed) throw failure();
    this.owner(); // held job/stream proof from the trusted launcher, not a body flag
  }
  private data = (chunk: unknown) => {
    try {
      this.assertOwnership();
      if (!this.pending || !Buffer.isBuffer(chunk)) throw failure();
      this.length += chunk.byteLength;
      if (this.length > MAX_FRAME + 1) throw failure();
      const newline = chunk.indexOf(10);
      if (newline !== -1 && newline !== chunk.byteLength - 1) throw failure();
      this.pieces.push(chunk);
      if (newline === -1) return;
      const raw = Buffer.concat(this.pieces, this.length).subarray(0, -1);
      if (raw.byteLength > MAX_FRAME || raw.includes(10)) throw failure();
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure();
      const response = value as Partial<Envelope>,
        expected = this.pending.envelope;
      if (
        response.run !== expected.run ||
        response.profileHash !== expected.profileHash ||
        response.session !== expected.session ||
        response.sequence !== expected.sequence
      )
        throw failure();
      const pending = this.pending;
      this.pending = undefined;
      this.pieces = [];
      this.length = 0;
      clearTimeout(pending.timer);
      pending.resolve(value);
    } catch {
      this.dispose();
    }
  };
  private end = () => {
    this.dispose();
  };
  exchange(request: unknown, timeoutMs: number): Promise<unknown> {
    try {
      this.assertOwnership();
      if (
        this.pending ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs <= 0 ||
        timeoutMs > 90000 ||
        !request ||
        typeof request !== 'object' ||
        Array.isArray(request)
      )
        throw failure();
      const r = request as Partial<Envelope>;
      if (
        r.run !== this.binding.run ||
        r.profileHash !== this.binding.profileHash ||
        r.session !== this.binding.session ||
        r.sequence !== this.sequence + 1
      )
        throw failure();
      const bytes = Buffer.from(JSON.stringify(request) + '\n');
      if (bytes.byteLength > MAX_FRAME + 1) throw failure();
      this.sequence = r.sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => this.dispose(), timeoutMs);
        timer.unref();
        this.pending = { envelope: r as Envelope, resolve, reject, timer };
        try {
          this.output.write(bytes, (error) => {
            if (error) this.dispose();
          });
        } catch {
          this.dispose();
        }
      });
    } catch {
      return Promise.reject(failure());
    }
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    const pending = this.pending;
    this.pending = undefined;
    this.pieces = [];
    this.length = 0;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(failure());
    }
    this.input.off('data', this.data);
    this.input.off('end', this.end);
    // Retain safe error listeners until stream close: no late unhandled error.
    this.input.destroy();
    this.output.destroy();
    // No process termination: the launcher remains responsible for its own job.
  }
}

export function bindAud01InheritedPorts(
  runtime: InventoryReconciliationRuntime,
  target: Aud01LocalTarget,
  input: Readable,
  output: Writable,
  owner: () => void,
  binding: Aud01NativeSessionBinding,
  clock: () => number = Date.now,
) {
  runtime.assertEnabled(); // default deny BEFORE attaching any stream listener
  const channel = new Aud01InheritedChannel(input, output, owner, binding);
  try {
    const ports = new Aud01NativePorts(runtime, target, channel, binding, clock);
    return { ports, channel };
  } catch (error) {
    channel.dispose();
    throw error;
  }
}

/** First private frame identifies a session; it grants no authority itself. */
export async function bootstrapAud01InheritedPorts(
  runtime: InventoryReconciliationRuntime,
  target: Aud01LocalTarget,
  input: Readable,
  output: Writable,
  owner: () => void,
  expected: Omit<Aud01NativeSessionBinding, 'session'>,
  timeoutMs: number,
  clock: () => number = Date.now,
) {
  runtime.assertEnabled();
  owner();
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 30000 ||
    expected.run !== target.run ||
    clock() + timeoutMs > expected.workDeadlineMs
  )
    throw failure();
  const binding = await new Promise<Aud01NativeSessionBinding>((resolve, reject) => {
    const parts: Buffer[] = [];
    let length = 0;
    const detach = () => {
      clearTimeout(timer);
      input.off('data', data);
      input.off('end', bad);
      input.off('error', bad);
    };
    const bad = () => {
      detach();
      input.destroy();
      output.destroy();
      reject(failure());
    };
    const data = (chunk: unknown) => {
      try {
        owner();
        if (!Buffer.isBuffer(chunk)) throw failure();
        length += chunk.byteLength;
        if (length > 2048) throw failure();
        parts.push(chunk);
        const newline = chunk.indexOf(10);
        if (newline === -1) return;
        if (newline !== chunk.byteLength - 1) throw failure();
        const raw = Buffer.concat(parts, length).subarray(0, -1);
        const frame = z
          .object({
            kind: z.literal('AUD01_SESSION'),
            binding: z
              .object({
                run: z.literal(expected.run),
                profileHash: z.literal(expected.profileHash),
                session: z.string().uuid(),
                workDeadlineMs: z.literal(expected.workDeadlineMs),
                cleanupDeadlineMs: z.literal(expected.cleanupDeadlineMs),
              })
              .strict(),
          })
          .strict()
          .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
        detach();
        resolve(frame.binding);
      } catch {
        bad();
      }
    };
    const timer = setTimeout(bad, timeoutMs);
    timer.unref();
    input.on('data', data);
    input.on('end', bad);
    input.on('error', bad);
  });
  return bindAud01InheritedPorts(runtime, target, input, output, owner, binding, clock);
}
