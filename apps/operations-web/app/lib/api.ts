export interface ApiEnvelope<T> {
  data: T;
  meta: {
    request_id: string;
    server_time: string;
    page_size?: number;
    next_cursor?: string | null;
  };
  links?: {
    self: string;
    next: string | null;
  };
}

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    field_errors?: Array<{ field: string; message: string }>;
  };
  meta?: { request_id?: string };
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
  ) {
    super(message);
  }
}

const pendingCommandKeys = new Map<string, string>();

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
    .join(',')}}`;
}

async function commandFingerprint(
  method: string,
  path: string,
  body: unknown,
  companyId?: string,
  accessToken?: string,
): Promise<string> {
  const input = new TextEncoder().encode(
    `${method}\u0000${path}\u0000${companyId ?? ''}\u0000${accessToken ?? ''}\u0000${canonicalize(body)}`,
  );
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function idempotencyKeyFor(
  method: string,
  path: string,
  body: unknown,
  companyId?: string,
  accessToken?: string,
): Promise<{
  fingerprint: string;
  key: string;
}> {
  const fingerprint = await commandFingerprint(method, path, body, companyId, accessToken);
  const existing = pendingCommandKeys.get(fingerprint);
  if (existing) return { fingerprint, key: existing };
  const key = crypto.randomUUID();
  pendingCommandKeys.set(fingerprint, key);
  if (pendingCommandKeys.size > 128) {
    const oldest = pendingCommandKeys.keys().next().value;
    if (oldest) pendingCommandKeys.delete(oldest);
  }
  return { fingerprint, key };
}

export function csrfCookie(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  return document.cookie
    .split('; ')
    .find((value) => value.startsWith('__Host-tbpsr_csrf='))
    ?.split('=')
    .slice(1)
    .join('=');
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    accessToken?: string;
    companyId?: string;
    body?: unknown;
    idempotent?: boolean;
    idempotencyKey?: string;
    expectedVersion?: number;
    csrf?: boolean;
  } = {},
): Promise<ApiEnvelope<T>> {
  const method = options.method ?? 'GET';
  const headers = new Headers({ Accept: 'application/json' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.accessToken) headers.set('Authorization', `Bearer ${options.accessToken}`);
  if (options.companyId) headers.set('X-Company-Id', options.companyId);
  const commandKey =
    options.idempotent && !options.idempotencyKey
      ? await idempotencyKeyFor(
          method,
          path,
          options.body ?? null,
          options.companyId,
          options.accessToken,
        )
      : null;
  if (options.idempotencyKey || commandKey) {
    headers.set('Idempotency-Key', options.idempotencyKey ?? commandKey!.key);
  }
  if (options.expectedVersion) headers.set('If-Match', `"v${options.expectedVersion}"`);
  if (options.csrf) {
    const csrf = csrfCookie();
    if (!csrf)
      throw new ApiError(
        'AUTH_CSRF_FAILED',
        'Sesi browser tidak memiliki token CSRF. Silakan masuk kembali.',
      );
    headers.set('X-CSRF-Token', decodeURIComponent(csrf));
  }
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if (response.status === 204) {
    if (commandKey) pendingCommandKeys.delete(commandKey.fingerprint);
    return {
      data: undefined as T,
      meta: {
        request_id: response.headers.get('x-request-id') ?? '',
        server_time: new Date().toISOString(),
      },
    };
  }
  const payload = (await response.json()) as ApiEnvelope<T> | ErrorEnvelope;
  if (!response.ok || 'error' in payload) {
    const failure = payload as ErrorEnvelope;
    throw new ApiError(failure.error.code, failure.error.message, failure.meta?.request_id);
  }
  if (commandKey) pendingCommandKeys.delete(commandKey.fingerprint);
  return payload;
}
