// Additional restriction for this owned test process; never an OS/native sandbox claim.
import net from 'node:net';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';

export function assertCatalogDestination(options) {
  if (
    !options ||
    options.path !== undefined ||
    options.host !== '127.0.0.1' ||
    ![4311, 4312, '4311', '4312'].includes(options.port) ||
    options.lookup !== undefined ||
    options.socket !== undefined
  )
    throw Object.assign(new Error('CATALOG_OUTBOUND_BLOCKED'), {
      code: 'CATALOG_OUTBOUND_BLOCKED',
    });
}

export function connectOptions(args) {
  if (Array.isArray(args[0])) return connectOptions(args[0]);
  if (typeof args[0] === 'object' && args[0] !== null) return args[0];
  if (typeof args[0] === 'number' || (typeof args[0] === 'string' && /^\d+$/.test(args[0])))
    return { port: args[0], host: typeof args[1] === 'string' ? args[1] : undefined };
  return { path: args[0] };
}

export function catalogFetch(originalFetch) {
  return function (input, init) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw Object.assign(new Error('CATALOG_OUTBOUND_BLOCKED'), {
        code: 'CATALOG_OUTBOUND_BLOCKED',
      });
    assertCatalogDestination({ host: url.hostname, port: url.port });
    // Redirects must be returned to the caller rather than following an unapproved origin.
    return originalFetch(input, { ...init, redirect: 'error' });
  };
}

export function installCatalogNetworkFence() {
  const marker = Symbol.for('tbpsr.catalog.network.fence');
  if (globalThis[marker]) return;
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    assertCatalogDestination(connectOptions(args));
    return Reflect.apply(connect, this, args);
  };
  dgram.createSocket = () => {
    throw Object.assign(new Error('CATALOG_UDP_BLOCKED'), { code: 'CATALOG_OUTBOUND_BLOCKED' });
  };
  globalThis.fetch = catalogFetch(globalThis.fetch);
  syncBuiltinESMExports();
  globalThis[marker] = true;
}

if (/^catalog-\d{14}$/.test(process.env.TBPSR_PUBLIC_CATALOG_REVIEW_RUN ?? ''))
  installCatalogNetworkFence();
