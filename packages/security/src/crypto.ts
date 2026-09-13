import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export function randomOpaqueToken(bytes = 32): string {
  if (bytes < 32) throw new Error('Opaque security tokens require at least 256 bits');
  return randomBytes(bytes).toString('base64url');
}

export function hmacHex(value: string, key: Buffer): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface CiphertextEnvelope {
  ciphertext: Buffer;
  keyId: string;
}

export function encryptSecret(value: string, key: Buffer, keyId: string): CiphertextEnvelope {
  if (key.length !== 32) throw new Error('AES-256-GCM requires a 32-byte key');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { ciphertext: Buffer.concat([iv, cipher.getAuthTag(), encrypted]), keyId };
}

export function decryptSecret(envelope: Buffer, key: Buffer): string {
  if (envelope.length < 29) throw new Error('Invalid ciphertext envelope');
  const iv = envelope.subarray(0, 12);
  const tag = envelope.subarray(12, 28);
  const payload = envelope.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
}
