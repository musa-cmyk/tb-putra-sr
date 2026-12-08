import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOperationsProxy } from '../proxy';

// DEMO-PUB-1: the demo's public catalog site names itself on public catalog reads only.
const KEY_NAME = 'TOKEN_HMAC_KEY_BASE64';
const testKey = Buffer.alloc(32, 9).toString('base64');
let saved: string | undefined;
beforeEach(() => {
  saved = process.env[KEY_NAME];
  process.env[KEY_NAME] = testKey;
});
afterEach(() => {
  if (saved === undefined) delete process.env[KEY_NAME];
  else process.env[KEY_NAME] = saved;
});

const embedded = () =>
  ({ internalApiBase: undefined, apiAuthentication: { mode: 'EMBEDDED' } }) as const;
const direct = () =>
  ({ internalApiBase: 'http://127.0.0.1:4000', apiAuthentication: { mode: 'DIRECT' } }) as const;
const listed = () => new Set(['tbpsr-katalog.vercel.app']);

function call(path: string, method = 'GET', routed = 'TBPSR-Katalog.vercel.app') {
  return new NextRequest(`https://tbpsr-demo.vercel.app${path}`, {
    method,
    headers: { host: 'tbpsr-demo.vercel.app', 'x-tbpsr-routed-host': routed },
  });
}
const routedHost = (response: Response) =>
  response.headers.get('x-middleware-request-x-tbpsr-routed-host');

describe('operations-web proxy, demo public catalog host', () => {
  it('honours a listed public hostname on public catalog reads', async () => {
    const proxy = createOperationsProxy({ loadConfig: embedded, publicHostnames: listed });
    expect(routedHost(await proxy(call('/api/v1/public/site')))).toBe('tbpsr-katalog.vercel.app');
    expect(routedHost(await proxy(call('/api/v1/public/products/semen/image', 'HEAD')))).toBe(
      'tbpsr-katalog.vercel.app',
    );
  });

  it('keeps the arrival hostname for unlisted names, other paths and writes', async () => {
    const proxy = createOperationsProxy({ loadConfig: embedded, publicHostnames: listed });
    for (const request of [
      call('/api/v1/public/site', 'GET', 'attacker.invalid'),
      call('/api/v1/users'),
      call('/api/v1/publication/hostnames'),
      call('/api/v1/public/site', 'POST'),
      call('/api/v1/public-x/site'),
    ])
      expect(routedHost(await proxy(request))).toBe('tbpsr-demo.vercel.app');
  });

  it('never honours the name outside the embedded demo', async () => {
    const proxy = createOperationsProxy({ loadConfig: direct, publicHostnames: listed });
    expect(routedHost(await proxy(call('/api/v1/public/site')))).toBe('tbpsr-demo.vercel.app');
  });

  it('honours nothing when DEMO_PUBLIC_HOSTNAMES is unset', async () => {
    const previous = process.env.DEMO_PUBLIC_HOSTNAMES;
    delete process.env.DEMO_PUBLIC_HOSTNAMES;
    try {
      const proxy = createOperationsProxy({ loadConfig: embedded });
      expect(routedHost(await proxy(call('/api/v1/public/site')))).toBe('tbpsr-demo.vercel.app');
    } finally {
      if (previous !== undefined) process.env.DEMO_PUBLIC_HOSTNAMES = previous;
    }
  });

  it('reads the list from DEMO_PUBLIC_HOSTNAMES, ignoring invalid entries', async () => {
    const previous = process.env.DEMO_PUBLIC_HOSTNAMES;
    process.env.DEMO_PUBLIC_HOSTNAMES = ' TBPSR-Katalog.vercel.app , bad host/x ,';
    try {
      const proxy = createOperationsProxy({ loadConfig: embedded });
      expect(routedHost(await proxy(call('/api/v1/public/site')))).toBe('tbpsr-katalog.vercel.app');
      expect(routedHost(await proxy(call('/api/v1/public/site', 'GET', 'bad host/x')))).toBe(
        'tbpsr-demo.vercel.app',
      );
    } finally {
      if (previous === undefined) delete process.env.DEMO_PUBLIC_HOSTNAMES;
      else process.env.DEMO_PUBLIC_HOSTNAMES = previous;
    }
  });
});
