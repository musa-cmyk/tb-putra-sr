// DEMO-ONLINE-2 (Owner decision 2026-11-25): the Vercel client demo runs this API inside the
// operations-web function instead of a separate server. Requests are injected in-process from the
// loopback address, so the trusted-proxy boundary of the deployed design is unchanged: the routed
// host header (set by the operations-web proxy) is trusted only from 127.0.0.1, exactly as in the
// laptop/Render demo where the API listens on loopback (infra/demo/render-start.sh). Demo only:
// APP_ENV must be staging. Never logs or returns secrets.
import { createPublicKey } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { bootstrap } from './app.factory.js';
import { DEMO_KEY_ID_DEFAULTS } from './embedded-defaults.js';

type Environment = Record<string, string | undefined>;

const SUPABASE_URL = /^postgres(ql)?:\/\/[^/]*\.supabase\.com[:/]/;
const SESSION_POOLER = /^(postgres(?:ql)?:\/\/[^/]*\.pooler\.supabase\.com):5432(?=[/?]|$)/;
const hostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Same environment shaping as infra/demo/render-start.sh, for a process that has no shell step.
 * Returns the demo hostname. Throws (without values) when the demo is misconfigured.
 */
export function prepareEmbeddedEnvironment(env: Environment = process.env): string {
  for (const name of [
    'DATABASE_URL',
    'JWT_PRIVATE_KEY_PEM',
    'TOKEN_HMAC_KEY_BASE64',
    'ENCRYPTION_KEY_BASE64',
    'PASSWORD_PEPPER',
  ])
    if (!env[name]) throw new Error(`Embedded demo: missing environment ${name}`);
  env.APP_ENV ??= 'staging';
  if (env.APP_ENV !== 'staging')
    throw new Error('Embedded demo: APP_ENV must be staging for the online demo');
  const host = (env.DEMO_HOSTNAME ?? env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim().toLowerCase();
  if (!hostnamePattern.test(host))
    throw new Error('Embedded demo: missing DEMO_HOSTNAME (or Vercel production hostname)');

  // DEMO-ONLINE-9: a sleeping function instance keeps its session-pooler clients, so a handful of
  // instances used up all 15 and every next request failed (EMAXCONNSESSION). The transaction
  // pooler (same host, port 6543) holds a server connection only while a transaction runs. The API
  // keeps no session state; migrations need a session lock and never run through this file.
  env.DATABASE_URL = env.DATABASE_URL!.replace(SESSION_POOLER, '$1:6543');
  // Supabase pooler: encrypt the connection unless the URL says otherwise (as render-start.sh).
  const url = env.DATABASE_URL;
  if (SUPABASE_URL.test(url) && !url.includes('sslmode='))
    env.DATABASE_URL = `${url}${url.includes('?') ? '&' : '?'}sslmode=require&uselibpqcompat=true`;
  env.NODE_ENV = 'production';
  // A serverless instance serves one request at a time; keep the database pool small.
  env.DB_POOL_MAX ??= '3';
  env.TOKEN_HMAC_KEY_ID ??= DEMO_KEY_ID_DEFAULTS.TOKEN_HMAC_KEY_ID;
  env.ENCRYPTION_KEY_ID ??= DEMO_KEY_ID_DEFAULTS.ENCRYPTION_KEY_ID;
  env.PASSWORD_PEPPER_ID ??= DEMO_KEY_ID_DEFAULTS.PASSWORD_PEPPER_ID;
  if (!env.JWT_PUBLIC_KEY_PEM) {
    const key = createPublicKey(env.JWT_PRIVATE_KEY_PEM!.replaceAll('\\n', '\n'));
    if (key.asymmetricKeyType !== 'rsa') throw new Error('Embedded demo: JWT key must be RSA');
    env.JWT_PUBLIC_KEY_PEM = (key.export({ type: 'spki', format: 'pem' }) as string).trim();
  }
  env.API_ALLOWED_ORIGINS = `https://${host}`;
  env.TRUSTED_PROXY_CIDRS = '127.0.0.1/32,::1/128';
  env.TRUSTED_HOST_HEADER = 'x-tbpsr-routed-host';
  env.JWT_ISSUER ??= `https://${host}`;
  env.JWT_AUDIENCE ??= 'tbpsr-operations';
  return host;
}

let instance: Promise<FastifyInstance> | undefined;

/** One initialised API per function instance; a failed start is retried on the next request. */
export function embeddedApi(): Promise<FastifyInstance> {
  instance ??= (async () => {
    prepareEmbeddedEnvironment();
    const app = await bootstrap();
    await app.init();
    const fastify = app.getHttpAdapter().getInstance();
    await fastify.ready();
    return fastify;
  })().catch((error: unknown) => {
    instance = undefined;
    throw error;
  });
  return instance;
}

const hopByHop = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-length',
  'host',
]);

/** Runs one web request through the API in-process, from the loopback address. */
export async function handleEmbeddedRequest(
  request: Request,
  api: Pick<FastifyInstance, 'inject'> | Promise<Pick<FastifyInstance, 'inject'>> = embeddedApi(),
): Promise<Response> {
  const target = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    if (!hopByHop.has(name)) headers[name] = value;
  });
  const body =
    request.method === 'GET' || request.method === 'HEAD'
      ? undefined
      : Buffer.from(await request.arrayBuffer());
  const reply = await (
    await api
  ).inject({
    method: request.method as 'GET',
    url: `${target.pathname}${target.search}`,
    headers,
    ...(body && body.length ? { payload: body } : {}),
    remoteAddress: '127.0.0.1',
  });
  const out = new Headers();
  for (const [name, value] of Object.entries(reply.headers)) {
    if (value === undefined || hopByHop.has(name)) continue;
    for (const item of Array.isArray(value) ? value : [value]) out.append(name, String(item));
  }
  const empty = reply.statusCode === 204 || reply.statusCode === 304 || request.method === 'HEAD';
  return new Response(empty ? null : new Uint8Array(reply.rawPayload), {
    status: reply.statusCode,
    headers: out,
  });
}
