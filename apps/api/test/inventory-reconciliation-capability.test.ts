import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InventoryReconciliationCapabilities } from '../src/modules/inventory-reconciliation/reconciliation-capability.js';
import type { ReportCapabilityContext } from '../src/modules/inventory-reconciliation/reconciliation-report.files.js';
import { stable } from '../src/modules/inventory-reconciliation/reconciliation.schemas.js';

// Public, deterministic test material only; no random or real credential issued.
const syntheticKey = () => Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const id = (n: number) => `6c000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = Date.parse('2026-11-02T00:00:00.000Z');
const context = (): ReportCapabilityContext => ({
  actor_id: id(2),
  session_id: id(3),
  security_epoch: 2,
  binding: {
    definition_version: 1,
    report_code: 'INVENTORY_RECONCILIATION_V1',
    run_id: id(4),
    job_id: id(5),
    attachment_id: id(6),
    company_id: id(1),
    branch_id: id(7),
    warehouse_id: id(8),
    requested_by: id(2),
    request_session_id: id(9),
    request_security_epoch: 1,
    source_hash: 'a'.repeat(64),
    sha256: 'b'.repeat(64),
    byte_size: 100,
    media_type: 'text/csv',
    generated_at: new Date(now).toISOString(),
  },
});
describe('AUD01 capability component, pure crypto with synthetic key', () => {
  it('is unavailable without a configured key and rejects invalid key size', () => {
    expect(() => new InventoryReconciliationCapabilities().issue(context(), now)).toThrow(
      expect.objectContaining({ code: 'DEPENDENCY_UNAVAILABLE' }),
    );
    expect(() => new InventoryReconciliationCapabilities(new Uint8Array(31))).toThrow();
  });
  it('uses the existing HMAC SHA256 shape, exact purpose/full context and five-minute limit', () => {
    const signer = new InventoryReconciliationCapabilities(syntheticKey()),
      c = context(),
      cap = signer.issue(c, now);
    const expected = createHmac('sha256', syntheticKey())
      .update(stable({ purpose: 'AUD01_PRIVATE_DOWNLOAD_V1', context: c, until: now + 300000 }))
      .digest('hex');
    expect(cap).toEqual({ until: now + 300000, signature: expected });
    expect(() => signer.verify(c, cap.until, cap.signature, now + 1)).not.toThrow();
  });
  it.each([
    'run_id',
    'job_id',
    'attachment_id',
    'company_id',
    'branch_id',
    'warehouse_id',
    'source_hash',
    'sha256',
    'byte_size',
    'generated_at',
    'request_session_id',
    'request_security_epoch',
  ] as const)('rejects replay after binding %s changes', (field) => {
    const signer = new InventoryReconciliationCapabilities(syntheticKey()),
      c = context(),
      cap = signer.issue(c, now);
    if (field === 'source_hash' || field === 'sha256') c.binding[field] = 'c'.repeat(64);
    else if (field === 'byte_size' || field === 'request_security_epoch') c.binding[field] += 1;
    else if (field === 'generated_at') c.binding[field] = new Date(now + 1).toISOString();
    else c.binding[field] = id(99);
    expect(() => signer.verify(c, cap.until, cap.signature, now)).toThrow(
      expect.objectContaining({ status: 403 }),
    );
  });
  it.each(['actor_id', 'session_id', 'security_epoch'] as const)(
    'rejects changed current %s',
    (field) => {
      const signer = new InventoryReconciliationCapabilities(syntheticKey()),
        c = context(),
        cap = signer.issue(c, now);
      if (field === 'security_epoch') c[field] += 1;
      else c[field] = id(99);
      expect(() => signer.verify(c, cap.until, cap.signature, now)).toThrow(
        expect.objectContaining({ status: 403 }),
      );
    },
  );
  it('can issue for a newly authorized session of the same owner, without reusing the old capability', () => {
    const signer = new InventoryReconciliationCapabilities(syntheticKey()),
      c = context(),
      old = signer.issue(c, now);
    c.session_id = id(20);
    c.security_epoch = 4;
    expect(() => signer.verify(c, old.until, old.signature, now)).toThrow();
    const current = signer.issue(c, now);
    expect(() => signer.verify(c, current.until, current.signature, now)).not.toThrow();
  });
  it.each([0, -1, 300001, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid expiry offset %s',
    (offset) => {
      const signer = new InventoryReconciliationCapabilities(syntheticKey()),
        c = context(),
        cap = signer.issue(c, now);
      expect(() => signer.verify(c, now + offset, cap.signature, now)).toThrow();
    },
  );
  it('rejects expiry, malformed MAC, foreign key and foreign-purpose signatures', () => {
    const signer = new InventoryReconciliationCapabilities(syntheticKey()),
      c = context(),
      cap = signer.issue(c, now);
    expect(() => signer.verify(c, cap.until, cap.signature, cap.until)).toThrow();
    expect(() => signer.verify(c, cap.until, 'not-a-mac', now)).toThrow();
    const foreign = new InventoryReconciliationCapabilities(new Uint8Array(32).fill(77)).issue(
      c,
      now,
    );
    expect(() => signer.verify(c, foreign.until, foreign.signature, now)).toThrow();
    const other = createHmac('sha256', syntheticKey())
      .update(stable({ purpose: 'upload', context: c, until: cap.until }))
      .digest('hex');
    expect(() => signer.verify(c, cap.until, other, now)).toThrow();
  });
  it('owns a key copy and fails closed after destroy without modifying caller material', () => {
    const key = syntheticKey(),
      original = Buffer.from(key),
      signer = new InventoryReconciliationCapabilities(key),
      c = context(),
      cap = signer.issue(c, now);
    key.fill(0);
    expect(() => signer.verify(c, cap.until, cap.signature, now)).not.toThrow();
    const freshCallerKey = Uint8Array.from(original),
      other = new InventoryReconciliationCapabilities(freshCallerKey);
    other.destroy();
    expect(Buffer.from(freshCallerKey).equals(original)).toBe(true);
    signer.destroy();
    expect(() => signer.verify(c, cap.until, cap.signature, now)).toThrow(
      expect.objectContaining({ code: 'DEPENDENCY_UNAVAILABLE' }),
    );
  });
});
