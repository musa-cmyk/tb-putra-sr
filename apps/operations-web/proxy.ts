import { loadOperationsWebConfig, type OperationsWebConfig } from '@tbpsr/config';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  GoogleCloudRunIdentityTokenProvider,
  type CloudRunIdentityTokenProvider,
} from './app/lib/cloud-run-identity';
import { EMBEDDED_KEY_HEADER, embeddedProxyKey } from './app/lib/embedded-key';

interface OperationsProxyDependencies {
  loadConfig?: () => OperationsWebConfig;
  identityTokenProvider?: CloudRunIdentityTokenProvider;
  /** DEMO-PUB-1: public catalog hostnames that may name themselves on public catalog reads. */
  publicHostnames?: () => ReadonlySet<string>;
}

const hostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// DEMO-PUB-1 (Owner 2026-12-09): the online demo's public catalog (apps/public-web, its own
// Vercel project) reads the catalog through this deployment's embedded API, sending its own
// hostname as the routed host. Only the hostnames listed in DEMO_PUBLIC_HOSTNAMES are honoured,
// only on GET/HEAD /api/v1/public/*, and only in EMBEDDED mode; every other request keeps the
// hostname it arrived on. That API is anonymous and read-only and serves only published content,
// so a listed name lets a caller read nothing the public catalog does not already show.
function demoPublicHostnames(): ReadonlySet<string> {
  return new Set(
    (process.env.DEMO_PUBLIC_HOSTNAMES ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter((name) => hostnamePattern.test(name)),
  );
}

function unavailable(): NextResponse {
  return new NextResponse('API dependency is unavailable', { status: 503 });
}

export function createOperationsProxy(dependencies: OperationsProxyDependencies = {}) {
  const loadConfig = dependencies.loadConfig ?? loadOperationsWebConfig;
  let identityTokenProvider = dependencies.identityTokenProvider;
  const publicHostnames = dependencies.publicHostnames ?? demoPublicHostnames;

  return async function operationsProxy(request: NextRequest): Promise<NextResponse> {
    let runtimeConfig: OperationsWebConfig;
    try {
      runtimeConfig = loadConfig();
    } catch {
      return unavailable();
    }

    const rawHost = request.headers.get('host') ?? '';
    const hostname = rawHost.replace(/:\d+$/, '').toLowerCase();
    if (!hostnamePattern.test(hostname)) {
      return new NextResponse('Site not found', { status: 404 });
    }

    const claimedHost = (request.headers.get('x-tbpsr-routed-host') ?? '').trim().toLowerCase();
    const headers = new Headers(request.headers);
    headers.delete('x-tbpsr-routed-host');
    headers.delete(EMBEDDED_KEY_HEADER);
    for (const name of [...headers.keys()]) {
      if (
        name === 'x-serverless-authorization' ||
        name === 'metadata-flavor' ||
        name.startsWith('x-goog-')
      ) {
        headers.delete(name);
      }
    }
    headers.set('x-tbpsr-routed-host', hostname);

    // DEMO-ONLINE-2: the API runs in this deployment (app/api/v1 and app/health route handlers);
    // pass the request on with the routed host and the proxy key instead of rewriting it.
    if (runtimeConfig.apiAuthentication.mode === 'EMBEDDED') {
      try {
        headers.set(EMBEDDED_KEY_HEADER, embeddedProxyKey());
      } catch {
        return unavailable();
      }
      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        request.nextUrl.pathname.startsWith('/api/v1/public/') &&
        claimedHost !== '' &&
        publicHostnames().has(claimedHost)
      ) {
        headers.set('x-tbpsr-routed-host', claimedHost);
      }
      return NextResponse.next({ request: { headers } });
    }

    if (runtimeConfig.apiAuthentication.mode === 'CLOUD_RUN') {
      try {
        identityTokenProvider ??= new GoogleCloudRunIdentityTokenProvider();
        const token = await identityTokenProvider.getToken(
          runtimeConfig.apiAuthentication.audience,
        );
        headers.set('x-serverless-authorization', `Bearer ${token}`);
      } catch {
        return unavailable();
      }
    }

    if (!runtimeConfig.internalApiBase) return unavailable();
    const target = new URL(
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
      runtimeConfig.internalApiBase,
    );
    return NextResponse.rewrite(target, { request: { headers } });
  };
}

const defaultProxy = createOperationsProxy();

export function proxy(request: NextRequest): Promise<NextResponse> {
  return defaultProxy(request);
}

export const config = { matcher: ['/api/v1/:path*', '/health/:path*'] };
