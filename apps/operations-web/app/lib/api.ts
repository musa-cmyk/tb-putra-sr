export interface ApiEnvelope<T> {
  data: T;
  meta: {
    request_id: string;
    server_time: string;
    page_size?: number;
    next_cursor?: string | null;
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
    expectedVersion?: number;
    csrf?: boolean;
  } = {},
): Promise<ApiEnvelope<T>> {
  const headers = new Headers({ Accept: 'application/json' });
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.accessToken) headers.set('Authorization', `Bearer ${options.accessToken}`);
  if (options.companyId) headers.set('X-Company-Id', options.companyId);
  if (options.idempotent) headers.set('Idempotency-Key', crypto.randomUUID());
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
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if (response.status === 204)
    return {
      data: undefined as T,
      meta: {
        request_id: response.headers.get('x-request-id') ?? '',
        server_time: new Date().toISOString(),
      },
    };
  const payload = (await response.json()) as ApiEnvelope<T> | ErrorEnvelope;
  if (!response.ok || 'error' in payload) {
    const failure = payload as ErrorEnvelope;
    throw new ApiError(failure.error.code, failure.error.message, failure.meta?.request_id);
  }
  return payload;
}
