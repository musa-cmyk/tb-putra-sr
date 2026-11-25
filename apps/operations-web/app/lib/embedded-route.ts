import { loadOperationsWebConfig } from '@tbpsr/config';
import { EMBEDDED_KEY_HEADER, isEmbeddedProxyKey } from './embedded-key';

// DEMO-ONLINE-2 (Owner decision 2026-11-25): only in EMBEDDED mode (staging demo on Vercel) do
// these route handlers run the API in this process. Anywhere else, or for a request that did not
// pass through the proxy, they answer 404 as if they did not exist.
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
    const { handleEmbeddedRequest } = await import(
      /* webpackIgnore: true */ /* turbopackIgnore: true */ '@tbpsr/api/embedded'
    );
    return await handleEmbeddedRequest(forwarded);
  } catch {
    return new Response('API dependency is unavailable', { status: 503 });
  }
}
