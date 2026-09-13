import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function proxy(request: NextRequest) {
  const apiBase = process.env.INTERNAL_API_BASE;
  if (!apiBase) return new NextResponse('API dependency is unavailable', { status: 503 });
  const rawHost = request.headers.get('host') ?? '';
  const hostname = rawHost.replace(/:\d+$/, '').toLowerCase();
  if (
    !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      hostname,
    )
  ) {
    return new NextResponse('Site not found', { status: 404 });
  }
  const headers = new Headers(request.headers);
  headers.delete('x-tbpsr-routed-host');
  headers.set('x-tbpsr-routed-host', hostname);
  const target = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, apiBase);
  return NextResponse.rewrite(target, { request: { headers } });
}

export const config = { matcher: ['/api/v1/:path*', '/health/:path*'] };
