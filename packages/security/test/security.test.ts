import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  matchingTotpCounter,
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

  it('still verifies passwords stored by argon2 0.45.1 (old PHC parameter order)', async () => {
    // Made with argon2@0.45.1, which wrote "m=,p=,t=" instead of the PHC
    // order "m=,t=,p=". Accounts created before the upgrade must keep working.
    const legacy =
      '$tbpsr$v1$p1$$argon2id$v=19$m=65536,p=1,t=3$r1gn7Lt5MGHkZQGOOXqMZA$AkuCOLD+LcTOdmihDquzrnNICXypJzwnflzIWmPatvc';
    const peppers = { p1: 'test-pepper-not-secret' };
    await expect(verifyPassword(legacy, 'legacy-fixture-password', peppers)).resolves.toBe(true);
    await expect(verifyPassword(legacy, 'wrong password', peppers)).resolves.toBe(false);
  });

  it('writes the standard PHC parameter order for new passwords', async () => {
    const hash = await hashPassword('correct horse battery staple', 'test-pepper', 'p1');
    expect(hash).toContain('$argon2id$v=19$m=65536,t=3,p=1$');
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
    expect(matchingTotpCounter(secret, code, 1_700_000_000_000)).toBe(
      Math.floor(1_700_000_000_000 / 30_000),
    );
  });

  it('rejects correctly signed JWTs with a wrong header or malformed required claims', () => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const signed = (header: object, claims: object) => {
      const body = `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(
        JSON.stringify(claims),
      ).toString('base64url')}`;
      const signature = createSign('RSA-SHA256').update(body).end().sign(privateKey, 'base64url');
      return `${body}.${signature}`;
    };
    const validClaims = {
      iss: 'https://api.test',
      aud: 'tbpsr',
      sub: 'user-id',
      session_id: 'session-id',
      company_id: 'company-id',
      security_epoch: 1,
      iat: 1_000,
      nbf: 1_000,
      exp: 1_600,
      jti: 'token-id',
    };
    const expected = { issuer: 'https://api.test', audience: 'tbpsr', clockSkewSeconds: 0 };
    expect(() =>
      verifyAccessToken(
        signed({ alg: 'RS256', typ: 'NOT-JWT' }, validClaims),
        publicKey,
        expected,
        1_001,
      ),
    ).toThrow('invalid token');
    expect(() =>
      verifyAccessToken(
        signed({ alg: 'RS256', typ: 'JWT' }, { ...validClaims, security_epoch: 0 }),
        publicKey,
        expected,
        1_001,
      ),
    ).toThrow('invalid token');
    expect(() =>
      verifyAccessToken(
        signed({ alg: 'RS256', typ: 'JWT' }, { ...validClaims, exp: '1600' }),
        publicKey,
        expected,
        1_001,
      ),
    ).toThrow('invalid token');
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
