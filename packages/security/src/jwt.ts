import { createSign, createVerify, randomUUID } from 'node:crypto';

export interface AccessClaims {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  nbf: number;
  exp: number;
  jti: string;
  session_id: string;
  company_id: string;
  security_epoch: number;
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeObject(value: string): Record<string, unknown> {
  const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new Error('invalid token');
  }
  return decoded as Record<string, unknown>;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNumericDate(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function signAccessToken(
  input: Omit<AccessClaims, 'iat' | 'nbf' | 'exp' | 'jti'>,
  privateKeyPem: string,
  ttlSeconds: number,
  now = Math.floor(Date.now() / 1000),
): { token: string; claims: AccessClaims } {
  const claims: AccessClaims = {
    ...input,
    iat: now,
    nbf: now,
    exp: now + ttlSeconds,
    jti: randomUUID(),
  };
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}`;
  const signature = createSign('RSA-SHA256').update(body).end().sign(privateKeyPem, 'base64url');
  return { token: `${body}.${signature}`, claims };
}

export function verifyAccessToken(
  token: string,
  publicKeyPem: string,
  expected: { issuer: string; audience: string; clockSkewSeconds?: number },
  now = Math.floor(Date.now() / 1000),
): AccessClaims {
  if (token.length > 8_192) throw new Error('invalid token');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error('invalid token');
  const header = decodeObject(parts[0]);
  if (header.alg !== 'RS256' || header.typ !== 'JWT') throw new Error('invalid token');
  const verified = createVerify('RSA-SHA256')
    .update(`${parts[0]}.${parts[1]}`)
    .end()
    .verify(publicKeyPem, parts[2], 'base64url');
  if (!verified) throw new Error('invalid token');
  const rawClaims = decodeObject(parts[1]);
  const skew = expected.clockSkewSeconds ?? 60;
  if (
    !isNonEmptyString(rawClaims.iss) ||
    !isNonEmptyString(rawClaims.sub) ||
    !isNonEmptyString(rawClaims.aud) ||
    !isNonEmptyString(rawClaims.jti) ||
    !isNonEmptyString(rawClaims.session_id) ||
    !isNonEmptyString(rawClaims.company_id) ||
    !isNumericDate(rawClaims.iat) ||
    !isNumericDate(rawClaims.nbf) ||
    !isNumericDate(rawClaims.exp) ||
    !Number.isSafeInteger(rawClaims.security_epoch) ||
    Number(rawClaims.security_epoch) <= 0
  ) {
    throw new Error('invalid token');
  }
  const claims = rawClaims as unknown as AccessClaims;
  if (claims.iss !== expected.issuer || claims.aud !== expected.audience)
    throw new Error('invalid token');
  if (claims.exp <= claims.iat || claims.nbf > claims.exp || claims.iat > now + skew) {
    throw new Error('invalid token');
  }
  if (claims.exp <= now - skew) throw new Error('expired token');
  if (claims.nbf > now + skew) throw new Error('invalid token');
  return claims;
}
