import type { FastifyRequest } from 'fastify';

export interface ActorContext {
  userId: string;
  companyId: string;
  sessionId: string;
  securityEpoch: number;
  requestId: string;
}

export type AuthenticatedRequest = FastifyRequest & { actor: ActorContext };

export interface ApiMeta {
  request_id: string;
  server_time: string;
  page_size?: number;
  next_cursor?: string | null;
  data_as_of?: string;
  freshness_status?: 'CURRENT' | 'STALE';
}

export interface ApiSuccess<T> {
  data: T;
  meta: ApiMeta;
  links?: Record<string, string | null>;
}

export function success<T>(
  request: FastifyRequest,
  data: T,
  extraMeta: Omit<ApiMeta, 'request_id' | 'server_time'> = {},
  links?: Record<string, string | null>,
): ApiSuccess<T> {
  const result: ApiSuccess<T> = {
    data,
    meta: { request_id: request.id, server_time: new Date().toISOString(), ...extraMeta },
  };
  if (links) result.links = links;
  return result;
}

export function parseExpectedVersion(request: FastifyRequest, bodyValue?: unknown): number {
  const header = request.headers['if-match'];
  const raw = header ?? bodyValue;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string') {
    const normalized = raw.replace(/^W\//, '').replaceAll('"', '');
    const match = /(?:v)?(\d+)$/.exec(normalized);
    if (match?.[1]) return Number(match[1]);
  }
  throw AppError.validation(
    'expected_version',
    'CURRENT_VERSION_REQUIRED',
    'Current version is required',
  );
}

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly fieldErrors: Array<{ field: string; code: string; message: string }> = [],
    readonly ruleCode?: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }

  static validation(field: string, code: string, message: string): AppError {
    return new AppError(422, 'VALIDATION_FAILED', 'One or more fields are invalid', false, [
      { field, code, message },
    ]);
  }
}
