import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  catalogReviewPlan,
  createCatalogFixture,
  catalogFixtureHttpHandler,
  closeCatalogJob,
} from '../public-catalog-review.mjs';

const run = 'catalog-20261029120000';
const request = { routedHost: '127.0.0.1' };
const url = '/api/v1/public/products';
const data = async (response) => (await response.json()).data;

test('Plan remains disabled, has run-local cache and strips business/proxy/Node configuration', () => {
  const plan = catalogReviewPlan(
    run,
    {
      PATH: 'local-tools',
      DATABASE_URL: 'PRIVATE_CANARY',
      INTERNAL_API_BASE: 'https://real.invalid',
      HTTP_PROXY: 'PRIVATE_PROXY',
      NODE_OPTIONS: '--inspect',
      JWT_PRIVATE_KEY_PEM: 'PRIVATE_KEY',
    },
    () => ['.env.example'],
  );
  assert.equal(plan.executionEnabled, false);
  assert.equal(plan.nativeBackend, null);
  assert.equal(plan.browserExecutable, null);
  assert.equal(plan.reuseExistingServer, false);
  assert.equal(plan.retries, 0);
  assert.equal(plan.environment.INTERNAL_API_BASE, 'http://127.0.0.1:4312');
  assert.equal(plan.environment.PATH, 'local-tools');
  assert.ok(!JSON.stringify(plan).includes('PRIVATE_'));
  assert.ok(!Object.hasOwn(plan.environment, 'NODE_OPTIONS'));
  assert.equal(plan.cache, `.local/catalog-review/${run}/next-cache`);
  assert.throws(() => catalogReviewPlan('../other'));
  assert.throws(() => catalogReviewPlan('catalog-20261029/../../escape'));
});

test('Workspace dotenv names and unreadable metadata are rejected before any runtime', () => {
  for (const name of ['.env', '.env.local', '.ENV.PRODUCTION'])
    assert.throws(
      () => catalogReviewPlan(run, {}, () => [name]),
      /CATALOG_REVIEW_LOCAL_ENV_FORBIDDEN/,
    );
  const denied = Object.assign(new Error('PRIVATE_CANARY'), { code: 'EACCES' });
  assert.throws(
    () =>
      catalogReviewPlan(run, {}, () => {
        throw denied;
      }),
    (error) =>
      error.code === 'EACCES' &&
      error.message === 'CATALOG_REVIEW_SOURCE_METADATA_UNAVAILABLE' &&
      error.stage === 'SOURCE_ENV_NAMES',
  );
});

test('SSR fixture returns only synthetic public DTOs and no external inquiry destination', async () => {
  const fixture = createCatalogFixture();
  const response = fixture.reply('/api/v1/public/site', request);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  const site = await data(response);
  assert.match(site.name, /sintetis/);
  assert.equal(site.contact.inquiry_url, null);
  const rows = await data(fixture.reply(url, request));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual(row.price, { mode: 'CONTACT_FOR_PRICE' });
    assert.equal(row.availability, 'CONTACT_STORE');
    assert.equal(row.inquiry_url, null);
    assert.ok(row.canonical_url.startsWith('http://127.0.0.1:4311/produk/'));
    assert.ok(!JSON.stringify(row).match(/company_id|supplier|cost|margin|reserved|quantity/));
  }
});

test('Search/category and both name sorts use the synthetic data, without network', async () => {
  const fixture = createCatalogFixture();
  const rows = await data(fixture.reply(`${url}?category=BAHAN&sort=name`, request));
  assert.deepEqual(
    rows.map((row) => row.name),
    ['Bata contoh', 'Semen contoh'],
  );
  const reverse = await data(fixture.reply(`${url}?category=BAHAN&sort=-name`, request));
  assert.deepEqual(
    reverse.map((row) => row.name),
    ['Semen contoh', 'Bata contoh'],
  );
  assert.deepEqual(await data(fixture.reply(`${url}?q=tidak-ada`, request)), []);
  const searched = await data(fixture.reply(`${url}?q=%20SEMEN%20`, request));
  assert.equal(searched[0].slug, 'semen-contoh');
});

test('Pagination reaches all four rows and rejects a cursor after filter/sort changes', async () => {
  const fixture = createCatalogFixture();
  let cursor = null;
  const slugs = [];
  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({ page_size: '1', sort: 'name' });
    if (cursor) query.set('cursor', cursor);
    const response = fixture.reply(`${url}?${query}`, request);
    assert.equal(response.status, 200);
    const body = await response.json();
    slugs.push(body.data[0].slug);
    cursor = body.meta.next_cursor;
    if (page === 0) {
      const changed = new URLSearchParams({ page_size: '1', sort: '-name', cursor });
      assert.equal(fixture.reply(`${url}?${changed}`, request).status, 400);
    }
  }
  assert.equal(cursor, null);
  assert.equal(new Set(slugs).size, 4);
});

test('Fixture rejects foreign origin/host, mutation, extra authority and duplicate query fields', () => {
  const fixture = createCatalogFixture();
  for (const [path, options] of [
    ['https://real.invalid/api/v1/public/products', request],
    ['/api/v1/users', request],
    [url, { routedHost: 'other.localhost' }],
    [url, { ...request, method: 'POST' }],
  ])
    assert.equal(fixture.reply(path, options).status, 404);
  for (const query of [
    'company_id=OTHER',
    'q=a&q=b',
    'page_size=0',
    'sort=invalid',
    'branch=OTHER',
  ])
    assert.equal(fixture.reply(`${url}?${query}`, request).status, 400);
  assert.equal(fixture.reply('/api/v1/public/products/unpublished', request).status, 404);
});

test('Fault is explicit and one-shot; request cap and close never fall back to real data', () => {
  const fixture = createCatalogFixture({ maxRequests: 2 });
  fixture.failNextProductRead();
  assert.equal(fixture.reply(url, request).status, 503);
  assert.equal(fixture.count, 1);
  assert.equal(fixture.reply(url, request).status, 200);
  assert.equal(fixture.reply(url, request).status, 429);
  fixture.close();
  assert.equal(fixture.reply(url, request).status, 503);
  assert.throws(() => fixture.failNextProductRead());
  assert.throws(() => createCatalogFixture({ maxRequests: 129 }));
});

function httpReply() {
  return {
    headersSent: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      this.body = body;
    },
    destroy() {
      this.destroyed = true;
    },
  };
}

test('SSR HTTP adapter preserves host binding and safe transport headers without a listener', async () => {
  const handler = catalogFixtureHttpHandler(createCatalogFixture());
  const reply = httpReply();
  await handler(
    { url, method: 'GET', headers: { host: '127.0.0.1:4312', 'x-tbpsr-routed-host': '127.0.0.1' } },
    reply,
  );
  assert.equal(reply.status, 200);
  assert.equal(reply.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(reply.body).data.length, 2);
  const foreign = httpReply();
  await handler(
    { url, method: 'GET', headers: { host: 'real.invalid', 'x-tbpsr-routed-host': '127.0.0.1' } },
    foreign,
  );
  assert.equal(foreign.status, 404);
});

test('HTTP adapter errors never forward arbitrary payloads or fall back to another server', async () => {
  const handler = catalogFixtureHttpHandler({
    reply() {
      throw new Error('PRIVATE_CANARY');
    },
  });
  const reply = httpReply();
  await handler({ url, method: 'GET', headers: { host: '127.0.0.1:4312' } }, reply);
  assert.equal(reply.status, 503);
  assert.ok(!reply.body.includes('PRIVATE_'));
});

function ownedJob() {
  const calls = [];
  let active = 2;
  const identity = 'mock-owned-job';
  const check = (value) => assert.equal(value, identity);
  const job = {
    calls,
    ownership: async () => ({ run, verified: true, jobIdentity: identity }),
    snapshot: async (value) => {
      check(value);
      calls.push('snapshot');
      return { jobIdentity: identity, active, exit: { exited: active === 0, code: 0 } };
    },
    stopAndWait: async (value) => {
      check(value);
      calls.push('graceful');
      active = 0;
      return { exited: true, code: 0 };
    },
    terminateOwned: async (value) => {
      check(value);
      calls.push('force');
      active = 0;
    },
    closeHandles: async (value) => {
      check(value);
      calls.push('handles');
      return true;
    },
    probeOwnedPorts: async (ports) => {
      assert.deepEqual(ports, [4311, 4312]);
      calls.push('ports');
      return { 4311: 0, 4312: 0 };
    },
  };
  return job;
}
const close = (job, options = {}) =>
  closeCatalogJob({ run, job, deadline: Date.now() + 60000, ...options });

test('Positive pre-cleanup count followed by actual graceful exit is not reported as a kill', async () => {
  const job = ownedJob();
  const receipt = await close(job);
  assert.equal(receipt.preActive, 2);
  assert.equal(receipt.postActive, 0);
  assert.equal(receipt.outcome, 'NORMAL_VERIFIED');
  assert.equal(receipt.forcedTerminationInvoked, false);
  assert.deepEqual(job.calls, ['snapshot', 'graceful', 'snapshot', 'handles', 'ports']);
});

test('CLOSED without process exit requires one owned force and never becomes normal', async () => {
  const job = ownedJob();
  job.stopAndWait = async () => ({ exited: false, code: null });
  const receipt = await close(job);
  assert.equal(receipt.outcome, 'FORCED_VERIFIED');
  assert.equal(receipt.forcedTerminationInvoked, true);
  assert.equal(job.calls.filter((call) => call === 'force').length, 1);
  const again = await close(job);
  assert.equal(again.failure, 'ALREADY_ATTEMPTED');
  assert.equal(job.calls.filter((call) => call === 'force').length, 1);
});

test('Foreign ownership never requests stop, force or handle closure', async () => {
  const job = ownedJob();
  job.ownership = async () => ({ run: 'other', verified: true, jobIdentity: 'other-job' });
  const receipt = await close(job);
  assert.equal(receipt.outcome, 'UNVERIFIED');
  assert.deepEqual(job.calls, []);
});

test('Changed job identity fails closed before attempting force', async () => {
  const job = ownedJob();
  job.snapshot = async () => ({ jobIdentity: 'other-job', active: 1 });
  const receipt = await close(job);
  assert.equal(receipt.failure, 'INVALID_OWNED_JOB_SNAPSHOT');
  assert.equal(receipt.outcome, 'UNVERIFIED');
  assert.deepEqual(job.calls, []);
});

test('Denied force records invocation and the safe error without retry or raw error', async () => {
  const job = ownedJob();
  job.stopAndWait = async () => ({ exited: false });
  job.terminateOwned = async () => {
    throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EPERM' });
  };
  const receipt = await close(job);
  assert.equal(receipt.forcedTerminationInvoked, true);
  assert.equal(receipt.failure, 'EPERM');
  assert.equal(receipt.outcome, 'UNVERIFIED');
  assert.ok(!JSON.stringify(receipt).includes('PRIVATE_'));
});

test('Denied graceful stop is not bypassed through forced termination or handle closure', async () => {
  const job = ownedJob();
  job.stopAndWait = async () => {
    throw Object.assign(new Error('PRIVATE_CANARY'), { code: 'EACCES' });
  };
  const receipt = await close(job);
  assert.equal(receipt.failure, 'EACCES');
  assert.equal(receipt.outcome, 'UNVERIFIED');
  assert.equal(receipt.forcedTerminationInvoked, false);
  assert.deepEqual(job.calls, ['snapshot']);
});

test('Unknown port state or nonzero exit cannot be labeled normal', async () => {
  const job = ownedJob();
  job.probeOwnedPorts = async () => ({ 4311: 0 });
  assert.equal((await close(job)).outcome, 'UNVERIFIED');
  const failed = ownedJob();
  failed.stopAndWait = async () => ({ exited: true, code: 1 });
  // Keep it zero so this specifically tests an unsuccessful exit, rather than forced cleanup.
  failed.snapshot = async () => ({
    jobIdentity: 'mock-owned-job',
    active: 0,
    exit: { exited: true, code: 1 },
  });
  assert.equal((await close(failed)).outcome, 'UNVERIFIED');
});

test('One absolute deadline is preserved; expired cleanup makes no calls', async () => {
  let now = 0;
  const job = ownedJob();
  job.ownership = async ({ deadline, signal }) => {
    assert.equal(deadline, 10);
    assert.ok(signal instanceof AbortSignal);
    now = 11;
    return { run, verified: true, jobIdentity: 'mock-owned-job' };
  };
  const receipt = await close(job, { clock: () => now, deadline: 10 });
  assert.equal(receipt.failure, 'CLEANUP_DEADLINE');
  assert.deepEqual(job.calls, []);
  assert.equal((await close(ownedJob(), { clock: () => 11, deadline: 10 })).outcome, 'UNVERIFIED');
});

test('An unresolved ownership call is bounded and aborted, never followed by a kill', async () => {
  const job = ownedJob();
  let signal;
  job.ownership = (options) => {
    signal = options.signal;
    return new Promise(() => {});
  };
  const receipt = await close(job, { deadline: Date.now() + 20 });
  assert.equal(receipt.failure, 'CLEANUP_DEADLINE');
  assert.equal(signal.aborted, true);
  assert.deepEqual(job.calls, []);
});
