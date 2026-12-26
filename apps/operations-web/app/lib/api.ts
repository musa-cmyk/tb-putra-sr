export interface ApiEnvelope<T> {
  data: T;
  meta: {
    request_id: string;
    server_time: string;
    page_size?: number;
    next_cursor?: string | null;
    data_as_of?: string;
    freshness_status?: 'CURRENT' | 'STALE';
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
    field_errors?: Array<{ field: string; code?: string; message: string }>;
  };
  meta?: { request_id?: string };
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly requestId?: string,
    public readonly status?: number,
    public readonly fieldErrors: Array<{ field: string; code?: string; message: string }> = [],
  ) {
    super(message);
  }
}

export interface ApiSessionSnapshot {
  accessToken: string | null;
  authBoundary: string;
  contextIdentity: string;
  contextRevision: number;
  revision: number;
}

export interface ApiSessionRecovery {
  snapshot: () => ApiSessionSnapshot;
  recognizesToken: (token: string) => boolean;
  acceptRefreshedToken: (token: string) => Promise<void>;
  clear: () => void;
}

// Bound only by the browser Provider, never during server rendering.
let activeSession: ApiSessionRecovery | null = null;
let refreshFlight: Promise<string> | null = null;
let logoutFlight: Promise<void> | null = null;
let refreshCommand: { session: ApiSessionRecovery; authBoundary: string; key: string } | null =
  null;

export function bindApiSession(session: ApiSessionRecovery): () => void {
  activeSession = session;
  return () => {
    if (activeSession === session) activeSession = null;
  };
}

export function assertApiSession(session: ApiSessionRecovery, snapshot: ApiSessionSnapshot): void {
  const current = session.snapshot();
  if (
    activeSession !== session ||
    current.authBoundary !== snapshot.authBoundary ||
    current.contextRevision !== snapshot.contextRevision
  ) {
    throw new ApiError('AUTH_SESSION_CHANGED', 'Sesi berubah. Silakan muat ulang halaman.');
  }
}

export async function runSessionLogout(operation: () => Promise<void>): Promise<void> {
  if (logoutFlight) return logoutFlight;
  // Login/MFA issuance waits for this cookie-mutating operation to finish. Its delayed
  // Set-Cookie response must not clear cookies issued by a newer login in this tab.
  const flight = Promise.resolve().then(operation);
  logoutFlight = flight;
  try {
    await flight;
  } finally {
    if (logoutFlight === flight) logoutFlight = null;
  }
}

function unusableSession(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    [
      'AUTH_REFRESH_INVALID',
      'AUTH_REFRESH_REUSED',
      'AUTH_SESSION_REVOKED',
      'AUTH_CSRF_FAILED',
      'AUTHENTICATION_REQUIRED',
      'AUTH_ACCESS_TOKEN_EXPIRED',
    ].includes(error.code)
  );
}

export async function waitForAccessTokenRefresh(): Promise<void> {
  // Logout waits for Set-Cookie from any rotation before revoking the cookie session.
  await refreshFlight?.catch(() => undefined);
}

export async function refreshAccessToken(
  session: ApiSessionRecovery | null = activeSession,
  snapshot: ApiSessionSnapshot | undefined = session?.snapshot(),
): Promise<string> {
  if (!session || !snapshot) {
    throw new ApiError('AUTHENTICATION_REQUIRED', 'Silakan masuk kembali.');
  }
  assertApiSession(session, snapshot);
  const current = session.snapshot();
  if (refreshFlight) {
    await refreshFlight;
    assertApiSession(session, snapshot);
    const token = session.snapshot().accessToken;
    if (!token) throw new ApiError('AUTHENTICATION_REQUIRED', 'Silakan masuk kembali.');
    return token;
  }
  // A late 401 for the previous token must use the completed rotation, not rotate again.
  if (current.accessToken && current.accessToken !== snapshot.accessToken) {
    return current.accessToken;
  }
  if (
    refreshCommand?.session !== session ||
    refreshCommand.authBoundary !== snapshot.authBoundary
  ) {
    refreshCommand = { session, authBoundary: snapshot.authBoundary, key: crypto.randomUUID() };
  }
  const command = refreshCommand;

  const flight = (async () => {
    try {
      const response = await apiRequest<{ access_token: string }>('/api/v1/auth/refresh', {
        method: 'POST',
        body: {},
        idempotencyKey: command.key,
        csrf: true,
      });
      // Keep the key only for ambiguous transport failures; a confirmed rotation is complete.
      if (refreshCommand === command) refreshCommand = null;
      assertApiSession(session, snapshot);
      if (session.snapshot().revision !== snapshot.revision) {
        throw new ApiError('AUTH_SESSION_CHANGED', 'Sesi berubah. Silakan muat ulang halaman.');
      }
      const token = response.data.access_token;
      if (!token) throw new ApiError('AUTH_REFRESH_INVALID', 'Refresh token is invalid');
      await session.acceptRefreshedToken(token);
      assertApiSession(session, snapshot);
      return token;
    } catch (error) {
      if (
        activeSession === session &&
        session.snapshot().authBoundary === snapshot.authBoundary &&
        session.snapshot().contextRevision === snapshot.contextRevision &&
        unusableSession(error)
      ) {
        session.clear();
      }
      throw error;
    }
  })();
  refreshFlight = flight;
  try {
    return await flight;
  } finally {
    if (refreshFlight === flight) refreshFlight = null;
  }
}

const pendingCommandKeys = new Map<string, { key: string; authBoundary: string }>();

export function clearPendingCommands(authBoundary: string): void {
  for (const [fingerprint, command] of pendingCommandKeys) {
    if (command.authBoundary === authBoundary) pendingCommandKeys.delete(fingerprint);
  }
}

function releaseCommand(command: { fingerprint: string; key: string }): void {
  if (pendingCommandKeys.get(command.fingerprint)?.key === command.key) {
    pendingCommandKeys.delete(command.fingerprint);
  }
}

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
  identity: Pick<ApiSessionSnapshot, 'authBoundary' | 'contextIdentity'>,
  companyId?: string,
  expectedVersion?: number,
): Promise<string> {
  const input = new TextEncoder().encode(
    canonicalize({
      method,
      path,
      companyId,
      expectedVersion,
      body,
      authBoundary: identity.authBoundary,
      contextIdentity: identity.contextIdentity,
    }),
  );
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function idempotencyKeyFor(
  method: string,
  path: string,
  body: unknown,
  identity: Pick<ApiSessionSnapshot, 'authBoundary' | 'contextIdentity'>,
  companyId?: string,
  expectedVersion?: number,
): Promise<{
  fingerprint: string;
  key: string;
}> {
  const fingerprint = await commandFingerprint(
    method,
    path,
    body,
    identity,
    companyId,
    expectedVersion,
  );
  const existing = pendingCommandKeys.get(fingerprint);
  if (existing) return { fingerprint, key: existing.key };
  const key = crypto.randomUUID();
  // An unresolved command must not lose its identity through size-based eviction.
  // Release confirmed commands individually, or all pending commands at an auth boundary.
  pendingCommandKeys.set(fingerprint, { key, authBoundary: identity.authBoundary });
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

interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  accessToken?: string;
  companyId?: string;
  body?: unknown;
  rawBody?: ArrayBuffer;
  responseType?: 'blob';
  idempotent?: boolean;
  idempotencyKey?: string;
  expectedVersion?: number;
  posContext?: { branch_id: string; warehouse_id: string; counter_id: string };
  csrf?: boolean;
  renewExpiredToken?: boolean;
}

type CommandListener = (command: { companyId: string; since: string }) => void;
const commandListeners = new Set<CommandListener>();

/** Tells a listener about every saved change (not sign-in, not the approval decision itself). */
export function onCommandSaved(listener: CommandListener): () => void {
  commandListeners.add(listener);
  return () => commandListeners.delete(listener);
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiEnvelope<T>> {
  const started = performance.now();
  const response = await executeApiRequest<T>(path, options);
  if (
    commandListeners.size &&
    options.companyId &&
    (options.method ?? 'GET') !== 'GET' &&
    // An import commit makes one price request per row; its own screen approves those together.
    !/^\/api\/v1\/(auth|me|approval-requests)(\/|$)|\/migration-batches\/[^/]+\/commit$/.test(path)
  ) {
    // Server clock, because the requests made by this change carry server times.
    const since = Date.parse(response.meta?.server_time) - (performance.now() - started) - 2_000;
    if (Number.isFinite(since))
      for (const listener of commandListeners)
        listener({ companyId: options.companyId, since: new Date(since).toISOString() });
  }
  return response;
}

export interface OperationalContext {
  company_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  counter_id: string | null;
}

export function contextIdentityFor(context: OperationalContext): string {
  return JSON.stringify([
    context.company_id,
    context.branch_id,
    context.warehouse_id,
    context.counter_id,
  ]);
}

export function selectSessionContext(
  context: OperationalContext,
  accessToken: string,
  version: number,
  refreshedVersion: () => number,
): Promise<ApiEnvelope<{ access_token: string }>> {
  const choice = { ...context };
  return executeApiRequest<{ access_token: string }>(
    '/api/v1/me/context',
    {
      method: 'POST',
      accessToken,
      idempotent: true,
      expectedVersion: version,
      body: { ...choice, expected_version: version },
    },
    () => {
      const expectedVersion = refreshedVersion();
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new ApiError('AUTH_SESSION_CHANGED', 'Sesi berubah. Silakan muat ulang halaman.');
      }
      return { expectedVersion, body: { ...choice, expected_version: expectedVersion } };
    },
  );
}

async function executeApiRequest<T>(
  path: string,
  options: ApiRequestOptions,
  prepareContextRetry?: () => { expectedVersion: number; body: unknown },
): Promise<ApiEnvelope<T>> {
  const endpoint = path.split(/[?#]/, 1)[0];
  if (endpoint === '/api/v1/auth/login' || endpoint === '/api/v1/auth/mfa/verify') {
    await logoutFlight?.catch(() => undefined);
    await waitForAccessTokenRefresh();
  }
  const authFlow = endpoint?.startsWith('/api/v1/auth/');
  const session = options.accessToken && !authFlow ? activeSession : null;
  const snapshot = session?.snapshot();
  const token = snapshot ? snapshot.accessToken : options.accessToken;
  if (session && !token) {
    throw new ApiError('AUTHENTICATION_REQUIRED', 'Silakan masuk kembali.');
  }
  if (session && !session.recognizesToken(options.accessToken!)) {
    throw new ApiError('AUTH_SESSION_CHANGED', 'Sesi berubah. Silakan muat ulang halaman.');
  }
  if (options.accessToken && options.idempotent && !options.idempotencyKey && !activeSession) {
    // A bearer value alone cannot establish a stable, rotation-independent command identity.
    throw new ApiError('AUTHENTICATION_REQUIRED', 'Silakan masuk kembali.');
  }
  const commandIdentity = snapshot ??
    activeSession?.snapshot() ?? {
      authBoundary: 'anonymous',
      contextIdentity: 'unselected',
    };
  const method = options.method ?? 'GET';
  const headers = new Headers({ Accept: 'application/json' });
  if (options.rawBody !== undefined && options.body !== undefined)
    throw new ApiError('INVALID_REQUEST', 'Pilih satu bentuk isi permintaan.');
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.rawBody !== undefined) headers.set('Content-Type', 'application/octet-stream');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.companyId) headers.set('X-Company-Id', options.companyId);
  if (options.posContext) {
    headers.set('X-Branch-Id', options.posContext.branch_id);
    headers.set('X-Warehouse-Id', options.posContext.warehouse_id);
    headers.set('X-Counter-Id', options.posContext.counter_id);
  }
  const commandKey =
    options.idempotent && !options.idempotencyKey
      ? await idempotencyKeyFor(
          method,
          path,
          options.body ?? null,
          commandIdentity,
          options.companyId,
          options.expectedVersion,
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
        'Sesi browser sudah tidak lengkap. Silakan masuk kembali.',
      );
    headers.set('X-CSRF-Token', decodeURIComponent(csrf));
  }
  const request: RequestInit = {
    method,
    credentials: 'include',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    ...(options.rawBody === undefined ? {} : { body: options.rawBody }),
  };
  if (session && snapshot) assertApiSession(session, snapshot);
  let response = await fetch(path, request);
  let payload: ApiEnvelope<T> | ErrorEnvelope | undefined;
  if (session && snapshot) assertApiSession(session, snapshot);
  if (response.status === 401) {
    payload = (await response.json()) as ApiEnvelope<T> | ErrorEnvelope;
    if (
      options.renewExpiredToken !== false &&
      session &&
      snapshot &&
      'error' in payload &&
      payload.error.code === 'AUTH_ACCESS_TOKEN_EXPIRED'
    ) {
      const renewedToken = await refreshAccessToken(session, snapshot);
      assertApiSession(session, snapshot);
      if (prepareContextRetry) {
        // Only the AUTH-06 helper opts into rebuilding OCC from the authoritative
        // refreshed profile. Ordinary commands retain their original body/version.
        const retry = prepareContextRetry();
        request.body = JSON.stringify(retry.body);
        headers.set('If-Match', `"v${retry.expectedVersion}"`);
        if (commandKey) {
          const fingerprint = await commandFingerprint(
            method,
            path,
            retry.body,
            commandIdentity,
            options.companyId,
            retry.expectedVersion,
          );
          releaseCommand(commandKey);
          pendingCommandKeys.set(fingerprint, {
            key: commandKey.key,
            authBoundary: commandIdentity.authBoundary,
          });
          commandKey.fingerprint = fingerprint;
          assertApiSession(session, snapshot);
        }
      }
      headers.set('Authorization', `Bearer ${renewedToken}`);
      // Reuse the serialized body and all original headers, including command/version keys.
      response = await fetch(path, request);
      payload = undefined;
      assertApiSession(session, snapshot);
    }
  }
  if (response.status === 204) {
    if (commandKey) releaseCommand(commandKey);
    return {
      data: undefined as T,
      meta: {
        request_id: response.headers.get('x-request-id') ?? '',
        server_time: new Date().toISOString(),
      },
    };
  }
  if (response.ok && options.responseType === 'blob') {
    const data = await response.blob();
    if (session && snapshot) assertApiSession(session, snapshot);
    if (commandKey) releaseCommand(commandKey);
    return {
      data: data as T,
      meta: {
        request_id: response.headers.get('x-request-id') ?? '',
        server_time: new Date().toISOString(),
      },
    };
  }
  payload ??= (await response.json()) as ApiEnvelope<T> | ErrorEnvelope;
  if (session && snapshot) assertApiSession(session, snapshot);
  if (!response.ok || 'error' in payload) {
    const failure = payload as ErrorEnvelope;
    throw new ApiError(
      failure.error.code,
      failure.error.message,
      failure.meta?.request_id,
      response.status,
      failure.error.field_errors ?? [],
    );
  }
  if (commandKey) releaseCommand(commandKey);
  return payload;
}
