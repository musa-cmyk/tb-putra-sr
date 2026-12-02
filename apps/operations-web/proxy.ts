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
}

const hostnamePattern =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function unavailable(): NextResponse {
  return new NextResponse('API dependency is unavailable', { status: 503 });
}

export function createOperationsProxy(dependencies: OperationsProxyDependencies = {}) {
  const loadConfig = dependencies.loadConfig ?? loadOperationsWebConfig;
  let identityTokenProvider = dependencies.identityTokenProvider;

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
