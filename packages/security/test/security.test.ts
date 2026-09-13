import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  normalizeHostname,
  signAccessToken,
  totpCode,
  verifyAccessToken,
  verifyPassword,
  verifyTotp,
} from '../src/index.js';

describe('F0-A cryptographic controls', () => {
  it('hashes passwords with Argon2id plus external pepper identity', async () => {
    const hash = await hashPassword(
      'correct horse battery staple',
      'test-pepper-value-which-is-secret',
      'p1',
    );
    expect(hash).toContain('$argon2id$');
    expect(hash).not.toContain('correct horse');
    await expect(
      verifyPassword(hash, 'correct horse battery staple', {
        p1: 'test-pepper-value-which-is-secret',
      }),
    ).resolves.toBe(true);
    await expect(
      verifyPassword(hash, 'wrong password', { p1: 'test-pepper-value-which-is-secret' }),
    ).resolves.toBe(false);
  });

  it('encrypts secrets with authenticated AES-256-GCM envelopes', () => {
    const key = randomBytes(32);
    const encrypted = encryptSecret('sensitive', key, 'k1');
    expect(encrypted.ciphertext.toString()).not.toContain('sensitive');
    expect(decryptSecret(encrypted.ciphertext, key)).toBe('sensitive');
  });

  it('issues only the locked access-token claims and verifies RS256', () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const issued = signAccessToken(
      {
        iss: 'https://api.test',
        aud: 'tbpsr',
        sub: 'user-id',
        session_id: 'session-id',
        company_id: 'company-id',
        security_epoch: 2,
      },
      privateKey,
      600,
      1_000,
    );
    const verified = verifyAccessToken(
      issued.token,
      publicKey,
      { issuer: 'https://api.test', audience: 'tbpsr', clockSkewSeconds: 0 },
      1_001,
    );
    expect(verified.security_epoch).toBe(2);
    expect(issued.token).not.toContain('role');
  });

  it('generates and verifies TOTP within the approved clock window', () => {
    const secret = generateTotpSecret();
    const code = totpCode(secret, 1_700_000_000_000);
    expect(verifyTotp(secret, code, 1_700_000_000_000)).toBe(true);
  });
});

describe('trusted hostname normalization', () => {
  it('normalizes an exact IDNA/case hostname', () => {
    expect(normalizeHostname('PUTRASR.Example.COM.', 'production')).toBe('putrasr.example.com');
  });

  it.each(['https://putrasr.example.com', 'putrasr.example.com:443', '*.example.com', '127.0.0.1'])(
    'rejects spoofable or non-host input %s',
    (value) => expect(() => normalizeHostname(value, 'production')).toThrow(),
  );
});
