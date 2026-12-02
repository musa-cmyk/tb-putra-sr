import { createHmac, timingSafeEqual } from 'node:crypto';

// DEMO-ONLINE-2: the proxy marks the requests it forwarded to the embedded API with a key derived
// from the deployment's token HMAC key, so the embedded route answers only requests that passed
// through the proxy (which strips client copies of the routed-host and key headers).
export const EMBEDDED_KEY_HEADER = 'x-tbpsr-embedded-key';

export function embeddedProxyKey(env: Record<string, string | undefined> = process.env): string {
  const secret = env.TOKEN_HMAC_KEY_BASE64;
  if (!secret) throw new Error('Embedded demo: missing token HMAC key');
  return createHmac('sha256', Buffer.from(secret, 'base64'))
    .update('tbpsr-embedded-proxy-v1')
    .digest('hex');
}

export function isEmbeddedProxyKey(
  value: string | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!value) return false;
  const expected = Buffer.from(embeddedProxyKey(env));
  const given = Buffer.from(value);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
