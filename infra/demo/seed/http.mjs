// Small API client for the online demo seed (DEMO-ONLINE-1). Talks to the API on loopback with
// the routed-host header, exactly like operations-web does; never logs tokens or passwords.
import { createHash } from 'node:crypto';

export class ApiFailure extends Error {
  constructor(method, path, status, body) {
    const fields = (body?.error?.field_errors ?? []).map((f) => `${f.field}:${f.code}`).join(',');
    super(
      `${method} ${path} → ${status} ${body?.error?.code ?? ''} ${body?.error?.message ?? ''}${fields ? ` [${fields}]` : ''}`,
    );
    this.status = status;
    this.code = body?.error?.code;
    this.fieldErrors = body?.error?.field_errors ?? [];
  }
}

/** Deterministic idempotency key per seed step, so a rerun replays instead of duplicating. */
export function stepKey(...parts) {
  const hex = createHash('sha256')
    .update(['tbpsr-demo-seed', ...parts].join('\u0000'))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function client({ base, host }) {
  const origin = `https://${host}`;
  let company = null;
  const sessions = new Set();
  async function call(token, method, path, body, options = {}) {
    const headers = {
      'x-tbpsr-routed-host': host,
      origin,
      ...(company ? { 'x-company-id': company } : {}),
      accept: 'application/json',
      ...(options.bytes ? { 'content-type': 'application/octet-stream' } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.key ? { 'idempotency-key': options.key } : {}),
      ...(options.version !== undefined ? { 'if-match': `"v${options.version}"` } : {}),
      ...(options.headers ?? {}),
    };
    const response = await fetch(base + path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(options.bytes ? { body: options.bytes } : {}),
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) throw new ApiFailure(method, path, response.status, parsed);
    return options.raw ? parsed : parsed?.data;
  }
  return {
    useCompany(id) {
      company = id;
    },
    page: (token, path) => call(token, 'GET', path, undefined, { raw: true }),
    get: (token, path, options) => call(token, 'GET', path, undefined, options),
    post: (token, path, body, options) => call(token, 'POST', path, body, options),
    put: (token, path, body, options) => call(token, 'PUT', path, body, options),
    /** PUT raw bytes (for example a product photo); never JSON-encoded. */
    putBytes: (token, path, bytes, options) =>
      call(token, 'PUT', path, undefined, { ...options, bytes }),
    patch: (token, path, body, options) => call(token, 'PATCH', path, body, options),
    delete: (token, path, options) => call(token, 'DELETE', path, undefined, options),
    async login(username, password, label) {
      const data = await call(
        null,
        'POST',
        '/api/v1/auth/login',
        { username, password, client_type: 'OPERATIONS_WEB', client_name: 'demo-seed' },
        { key: stepKey('login', label, String(Date.now()), String(Math.random())) },
      );
      if (!data?.access_token) throw new Error(`login ${label}: no access token (MFA/lockout?)`);
      sessions.add(data.access_token);
      return data.access_token;
    },
    /** Ends a seed session (accounts allow only a few active sessions). Errors are ignored. */
    async logout(token) {
      sessions.delete(token);
      await call(
        token,
        'POST',
        '/api/v1/auth/logout',
        {},
        {
          key: stepKey('logout', String(Date.now()), String(Math.random())),
        },
      ).catch(() => undefined);
    },
    async logoutAll() {
      for (const token of [...sessions]) await this.logout(token);
    },
  };
}
