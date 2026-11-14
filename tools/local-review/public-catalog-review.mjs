import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanEnvironment } from './verify-local.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const webOrigin = 'http://127.0.0.1:4311';
const apiOrigin = 'http://127.0.0.1:4312';
const validRun = (run) => typeof run === 'string' && /^catalog-\d{14}$/.test(run);

// A preparation description, never an execution authorization or a native launcher.
export function catalogReviewPlan(run, inherited = {}, readDirectoryNames = readdirSync) {
  if (!validRun(run)) throw new Error('INVALID_CATALOG_REVIEW_RUN');
  // Check names only, before Next can load dotenv. Access failures propagate, never mean absent.
  for (const directory of [root, resolve(root, 'apps/public-web')]) {
    let names;
    try {
      names = readDirectoryNames(directory);
    } catch (error) {
      throw Object.assign(new Error('CATALOG_REVIEW_SOURCE_METADATA_UNAVAILABLE'), {
        code: safeFailure(error),
        stage: 'SOURCE_ENV_NAMES',
      });
    }
    if (names.some((name) => /^\.env(?:$|\.)/i.test(name) && name.toLowerCase() !== '.env.example'))
      throw new Error('CATALOG_REVIEW_LOCAL_ENV_FORBIDDEN');
  }
  return Object.freeze({
    run,
    executionEnabled: false,
    root,
    webOrigin,
    apiOrigin,
    output: resolve(root, '.local/local-review', run),
    cache: `.local/catalog-review/${run}/next-cache`,
    reuseExistingServer: false,
    retries: 0,
    browserExecutable: null,
    nativeBackend: null,
    environment: Object.freeze({
      ...cleanEnvironment(inherited),
      NODE_ENV: 'development',
      INTERNAL_API_BASE: apiOrigin,
      TBPSR_PUBLIC_CATALOG_REVIEW_RUN: run,
      NEXT_TELEMETRY_DISABLED: '1',
    }),
  });
}

const products = [
  ['semen-contoh', 'Semen contoh', 'BAHAN', 'Bahan bangunan'],
  ['bata-contoh', 'Bata contoh', 'BAHAN', 'Bahan bangunan'],
  ['pipa-contoh', 'Pipa contoh', 'PIPA', 'Pipa'],
  ['cat-contoh', 'Cat contoh', 'CAT', 'Cat'],
].map(([slug, name, code, category]) => ({
  slug,
  name,
  description: 'Data sintetis untuk pengujian tampilan, bukan barang atau harga toko.',
  category: { code, name: category },
  brand: null,
  variants: [{ label: 'Contoh', unit: 'PCS' }],
  price: { mode: 'CONTACT_FOR_PRICE' },
  availability: 'CONTACT_STORE',
  canonical_url: `${webOrigin}/produk/${slug}`,
  inquiry_url: null,
  seo: { title: null, description: null },
}));
const site = {
  name: 'Katalog sintetis TB Putra SR',
  tagline: 'Khusus pengujian tampilan',
  about: 'Data sintetis. Tidak terhubung ke data toko.',
  canonical_url: `${webOrigin}/`,
  seo: { title: null, description: null },
  hero: { title: 'Katalog sintetis', body: null },
  navigation: [
    { href: '/', label: 'Beranda' },
    { href: '/produk', label: 'Produk' },
    { href: '/kontak', label: 'Kontak' },
  ],
  contact: { phone: null, email: null, whatsapp: null, inquiry_url: null },
  opening_status: 'CONTACT_STORE',
};

// No listener, fetch, disk access or process is created by this module or fixture factory.
// An owned HTTP adapter may call reply; fault controls remain private harness methods.
export function createCatalogFixture({ maxRequests = 128 } = {}) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 128)
    throw new Error('INVALID_FIXTURE_REQUEST_CAP');
  let count = 0;
  let fault = 0;
  let closed = false;
  const response = (status, data) =>
    Response.json(
      status === 200
        ? { data, meta: { next_cursor: null } }
        : { error: { code: status === 503 ? 'DEPENDENCY_UNAVAILABLE' : 'NOT_FOUND' } },
      {
        status,
        headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' },
      },
    );
  return {
    get count() {
      return count;
    },
    close() {
      closed = true;
      fault = 0;
    },
    failNextProductRead() {
      if (closed) throw new Error('FIXTURE_CLOSED');
      fault = 1;
    },
    reply(rawUrl, { method = 'GET', routedHost } = {}) {
      if (closed) return response(503);
      if (++count > maxRequests) return response(429);
      if (method !== 'GET' || routedHost !== '127.0.0.1') return response(404);
      let url;
      try {
        if (typeof rawUrl !== 'string' || rawUrl.length > 2400) return response(404);
        url = new URL(rawUrl, apiOrigin);
      } catch {
        return response(404);
      }
      if (url.origin !== apiOrigin || url.username || url.password || url.hash)
        return response(404);
      if (url.pathname === '/api/v1/public/site' && !url.search) return response(200, site);
      if (url.pathname === '/api/v1/public/categories' && !url.search)
        return response(200, [
          { code: 'BAHAN', name: 'Bahan bangunan' },
          { code: 'PIPA', name: 'Pipa' },
          { code: 'CAT', name: 'Cat' },
        ]);
      if (url.pathname === '/api/v1/public/branches' && !url.search) return response(200, []);
      if (url.pathname === '/api/v1/public/products') {
        const query = url.searchParams;
        if (
          [...query.keys()].some(
            (key) => !['q', 'category', 'sort', 'cursor', 'page_size'].includes(key),
          ) ||
          [...query.keys()].some((key) => query.getAll(key).length !== 1)
        )
          return response(400);
        const q = (query.get('q') ?? '').trim().toLowerCase();
        const category = query.get('category') ?? '';
        const sort = query.get('sort') ?? 'public_sort_order';
        const rawSize = query.get('page_size') ?? '2';
        if (
          q.length > 100 ||
          (category && !['BAHAN', 'PIPA', 'CAT'].includes(category)) ||
          !['public_sort_order', 'name', '-name'].includes(sort) ||
          !/^\d{1,3}$/.test(rawSize) ||
          Number(rawSize) < 1 ||
          Number(rawSize) > 100
        )
          return response(400);
        const size = Number(rawSize);
        const scope = createHash('sha256')
          .update(JSON.stringify([q, category, sort, size]))
          .digest('hex');
        let offset = 0;
        if (query.has('cursor')) {
          const match = /^fixture:([1-3]):([a-f0-9]{64})$/.exec(query.get('cursor') ?? '');
          if (
            !match ||
            match[2] !== scope ||
            Number(match[1]) % size !== 0 ||
            size >= products.length
          )
            return response(400);
          offset = Number(match[1]);
        }
        if (fault > 0) {
          fault--;
          return response(503);
        }
        const rows = products.filter(
          (product) =>
            (!q || product.name.toLowerCase().includes(q)) &&
            (!category || product.category.code === category),
        );
        if (sort !== 'public_sort_order')
          rows.sort((a, b) =>
            a.name === b.name ? 0 : (a.name < b.name ? -1 : 1) * (sort === '-name' ? -1 : 1),
          );
        const next = offset + size < rows.length ? `fixture:${offset + size}:${scope}` : null;
        return Response.json(
          { data: rows.slice(offset, offset + size), meta: { next_cursor: next } },
          { headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } },
        );
      }
      const slug = /^\/api\/v1\/public\/products\/([a-z0-9-]+)$/.exec(url.pathname)?.[1];
      const product = !url.search && products.find((row) => row.slug === slug);
      return product ? response(200, product) : response(404);
    },
  };
}

// Request adapter only: no server/listener is created here.
export function catalogFixtureHttpHandler(fixture) {
  return async (request, reply) => {
    try {
      const response = fixture.reply(
        request.headers?.host === '127.0.0.1:4312' ? request.url : 'http://invalid.invalid/',
        { method: request.method, routedHost: request.headers?.['x-tbpsr-routed-host'] },
      );
      const body = await response.text();
      if (Buffer.byteLength(body) > 16384) throw new Error('FIXTURE_RESPONSE_TOO_LARGE');
      reply.writeHead(response.status, Object.fromEntries(response.headers));
      reply.end(body);
    } catch {
      if (reply.headersSent) reply.destroy();
      else {
        reply.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        reply.end('{"error":{"code":"DEPENDENCY_UNAVAILABLE"}}');
      }
    }
  };
}

function safeFailure(error) {
  return [
    'EACCES',
    'EPERM',
    'ERR_ACCESS_DENIED',
    'CLEANUP_DEADLINE',
    'INVALID_OWNED_JOB_SNAPSHOT',
  ].includes(error?.code)
    ? error.code
    : 'UNCLASSIFIED';
}

const cleanupStarted = new WeakSet();

// Only a live, run-bound owned-job capability is accepted. No PID/taskkill fallback exists.
// This is a cleanup protocol, not a Windows backend or proof of Next's normal shutdown.
export async function closeCatalogJob({ run, job, deadline, clock = Date.now }) {
  const receipt = {
    outcome: 'UNVERIFIED',
    stage: 'OWNERSHIP',
    preActive: null,
    postActive: null,
    gracefulRequested: false,
    forcedTerminationInvoked: false,
    handlesClosed: false,
    portsClosed: false,
  };
  if (
    !validRun(run) ||
    !Number.isFinite(deadline) ||
    !Number.isFinite(clock()) ||
    deadline <= clock()
  )
    return receipt;
  if (!job || typeof job !== 'object') return receipt;
  if (cleanupStarted.has(job)) return { ...receipt, failure: 'ALREADY_ATTEMPTED' };
  cleanupStarted.add(job);
  let timer;
  const step = async (stage, operation, limitMs) => {
    receipt.stage = stage;
    const remaining = Math.min(deadline - clock(), limitMs);
    if (!Number.isFinite(remaining) || remaining <= 0)
      throw Object.assign(new Error(), { code: 'CLEANUP_DEADLINE' });
    const controller = new AbortController();
    try {
      return await Promise.race([
        operation(controller.signal),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Object.assign(new Error(), { code: 'CLEANUP_DEADLINE' }));
          }, remaining);
        }),
      ]);
    } finally {
      controller.abort();
      clearTimeout(timer);
    }
  };
  try {
    const ownership = await step(
      'OWNERSHIP',
      (signal) => job.ownership({ deadline, signal }),
      5000,
    );
    if (ownership.run !== run || ownership.verified !== true || !ownership.jobIdentity)
      return receipt;
    const identity = ownership.jobIdentity;
    const snapshot = async (signal) => {
      const state = await job.snapshot(identity, { deadline, signal });
      if (state.jobIdentity !== identity || !Number.isSafeInteger(state.active) || state.active < 0)
        throw Object.assign(new Error(), { code: 'INVALID_OWNED_JOB_SNAPSHOT' });
      return state;
    };
    const before = await step('PRE_SNAPSHOT', snapshot, 5000);
    receipt.preActive = before.active;
    let exit = before.exit;
    if (before.active > 0) {
      receipt.gracefulRequested = true;
      try {
        exit = await step(
          'GRACEFUL',
          (signal) => job.stopAndWait(identity, { deadline, signal }),
          10000,
        );
      } catch (error) {
        receipt.gracefulFailure = safeFailure(error);
        if (['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(receipt.gracefulFailure)) {
          receipt.failure = receipt.gracefulFailure;
          return receipt;
        }
      }
    }
    let after = await step('POST_SNAPSHOT', snapshot, 5000);
    if (after.active > 0) {
      receipt.forcedTerminationInvoked = true;
      await step('FORCE', (signal) => job.terminateOwned(identity, { deadline, signal }), 10000);
      after = await step('VERIFY_ZERO', snapshot, 10000);
    }
    receipt.postActive = after.active;
    if (after.active !== 0) return receipt;
    receipt.handlesClosed =
      (await step(
        'CLOSE_HANDLES',
        (signal) => job.closeHandles(identity, { deadline, signal }),
        5000,
      )) === true;
    const ports = await step(
      'PORTS',
      (signal) => job.probeOwnedPorts([4311, 4312], { deadline, signal }),
      5000,
    );
    receipt.portsClosed = ports?.[4311] === 0 && ports?.[4312] === 0;
    if (receipt.handlesClosed && receipt.portsClosed)
      receipt.outcome = receipt.forcedTerminationInvoked
        ? 'FORCED_VERIFIED'
        : exit?.exited === true && exit.code === 0 && !receipt.gracefulFailure
          ? 'NORMAL_VERIFIED'
          : 'UNVERIFIED';
    return receipt;
  } catch (error) {
    receipt.failure = safeFailure(error);
    return receipt;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.stderr.write(
    'PUBLIC_CATALOG_REVIEW_NOT_EXECUTABLE: native ownership binding is absent.\n',
  );
  process.exitCode = 2;
}
