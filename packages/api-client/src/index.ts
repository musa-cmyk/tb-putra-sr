import createClient from 'openapi-fetch';
import type { paths } from './generated.js';

export type { components, operations, paths } from './generated.js';

export function createApiClient(baseUrl: string, fetchImplementation: typeof fetch = fetch) {
  return createClient<paths>({ baseUrl, fetch: fetchImplementation, credentials: 'include' });
}
