import { loadOperationsWebConfig } from '@tbpsr/config';
import { EMBEDDED_KEY_HEADER, isEmbeddedProxyKey } from './embedded-key';

// DEMO-ONLINE-2 (Owner decision 2026-11-25): only in EMBEDDED mode (staging demo on Vercel) do
// these route handlers run the API in this process. Anywhere else, or for a request that did not
// pass through the proxy, they answer 404 as if they did not exist.
type EmbeddedModule = { handleEmbeddedRequest: (request: Request) => Promise<Response> };

// The workspace package when its link was shipped with the function, else the built file next to
// the app in the monorepo (both are traced by next.config.ts).
async function loadEmbeddedApi(): Promise<EmbeddedModule> {
  try {
    return (await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ '@tbpsr/api/embedded'
    )) as EmbeddedModule;
  } catch (first) {
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    for (const base of [process.cwd(), join(process.cwd(), 'apps/operations-web')]) {
      try {
        return (await import(
          /* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(
            join(base, '../api/dist/embedded.js'),
          ).href
        )) as EmbeddedModule;
      } catch {
        // try the next location
      }
    }
    throw first;
  }
}

const notFound = () => new Response('Not found', { status: 404 });

export async function embeddedApiRoute(request: Request): Promise<Response> {
  let embedded: boolean;
  try {
    embedded = loadOperationsWebConfig().apiAuthentication.mode === 'EMBEDDED';
  } catch {
    return notFound();
  }
  if (!embedded || !isEmbeddedProxyKey(request.headers.get(EMBEDDED_KEY_HEADER))) return notFound();
  const headers = new Headers(request.headers);
  headers.delete(EMBEDDED_KEY_HEADER);
  const bodyless = request.method === 'GET' || request.method === 'HEAD';
  const forwarded = new Request(request.url, {
    method: request.method,
    headers,
    body: bodyless ? null : await request.arrayBuffer(),
  });
  try {
    const { handleEmbeddedRequest } = await loadEmbeddedApi();
    return await handleEmbeddedRequest(forwarded);
  } catch (error) {
    // Name, code and message only (no request data); config errors name variables, not values.
    const e = error as { name?: string; code?: string; message?: string };
    console.error(
      'Embedded API unavailable:',
      e.name ?? 'Error',
      e.code ?? '',
      String(e.message ?? '').slice(0, 300),
    );
    return new Response('API dependency is unavailable', { status: 503 });
  }
}
