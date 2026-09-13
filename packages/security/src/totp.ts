import { createHmac, randomBytes } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(value: string): Buffer {
  let bits = '';
  for (const character of value.replaceAll('=', '').toUpperCase()) {
    const index = BASE32.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 secret');
    bits += index.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  const bytes = randomBytes(20);
  let bits = [...bytes].map((byte) => byte.toString(2).padStart(8, '0')).join('');
  let result = '';
  while (bits.length >= 5) {
    result += BASE32[Number.parseInt(bits.slice(0, 5), 2)];
    bits = bits.slice(5);
  }
  if (bits) result += BASE32[Number.parseInt(bits.padEnd(5, '0'), 2)];
  return result;
}

export function totpCode(secret: string, timeMs = Date.now(), stepSeconds = 30): string {
  const counter = Math.floor(timeMs / 1000 / stepSeconds);
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(bytes).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret: string, code: string, timeMs = Date.now()): boolean {
  return matchingTotpCounter(secret, code, timeMs) !== null;
}

export function matchingTotpCounter(
  secret: string,
  code: string,
  timeMs = Date.now(),
): number | null {
  for (const window of [-1, 0, 1]) {
    const candidateTime = timeMs + window * 30_000;
    if (totpCode(secret, candidateTime) === code) {
      return Math.floor(candidateTime / 30_000);
    }
  }
  return null;
}

export function generateRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => randomBytes(8).toString('hex').toUpperCase());
}
