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
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) throw new Error('invalid token');
  const verified = createVerify('RSA-SHA256')
    .update(`${parts[0]}.${parts[1]}`)
    .end()
    .verify(publicKeyPem, parts[2], 'base64url');
  if (!verified) throw new Error('invalid token');
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as AccessClaims;
  const skew = expected.clockSkewSeconds ?? 60;
  if (claims.iss !== expected.issuer || claims.aud !== expected.audience)
    throw new Error('invalid token');
  if (claims.nbf > now + skew || claims.exp <= now - skew) throw new Error('expired token');
  if (!claims.sub || !claims.session_id || !claims.company_id || !claims.jti)
    throw new Error('invalid token');
  return claims;
}
