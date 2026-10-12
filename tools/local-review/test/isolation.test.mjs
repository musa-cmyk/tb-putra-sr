import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertOwnedContainer,
  assertOwnedVolume,
  browserEnvironment,
  cleanEnvironment,
} from '../verify-local.mjs';
import { join } from 'node:path';

const expected = {
  id: 'unique-id',
  name: 'review-own',
  image: 'sha256:local-image',
  volume: 'review-own-volume',
  run: 'unique-run',
};
const fixture = () => ({
  Id: expected.id,
  Name: `/${expected.name}`,
  Image: expected.image,
  Config: {
    Labels: { 'tbpsr.purpose': 'local-review-disposable', 'tbpsr.review-run': expected.run },
  },
  Mounts: [{ Type: 'volume', Name: expected.volume, Destination: '/var/lib/postgresql/data' }],
  NetworkSettings: {
    Networks: { bridge: {} },
    Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '12345' }] },
  },
});

test('Cache Chromium Windows memakai instalasi lokal; override tidak diwariskan', () => {
  assert.deepEqual(browserEnvironment({ LOCALAPPDATA: 'cache-lokal' }, 'win32'), {
    PLAYWRIGHT_BROWSERS_PATH: join('cache-lokal', 'ms-playwright'),
  });
  assert.throws(() => browserEnvironment({}, 'win32'));
});

test('Linux tanpa LOCALAPPDATA memakai cache standar yang sudah dipasang CI', () => {
  assert.deepEqual(browserEnvironment({}, 'linux'), {});
});

test('Konteks bisnis, database UAT, token, kredensial cloud dan opsi Node tidak diwariskan', () => {
  const actual = cleanEnvironment({
    PATH: 'test-path',
    TEMP: 'test-temp',
    DATABASE_URL: 'secret',
    PRICING_TEST_DATABASE_URL: 'secret',
    UAT_POSTGRES_URL: 'secret',
    NODE_OPTIONS: 'unsafe',
    GOOGLE_APPLICATION_CREDENTIALS: 'secret',
    JWT_PRIVATE_KEY_PEM: 'secret',
    CI: 'true',
  });
  assert.deepEqual(actual, {
    PATH: 'test-path',
    TEMP: 'test-temp',
    NODE_ENV: 'test',
    APP_ENV: 'test',
    NO_COLOR: '1',
  });
});
test('Container milik run dengan binding loopback dapat diverifikasi', () => {
  assert.equal(assertOwnedContainer(fixture(), expected), '12345');
});
for (const [name, change] of [
  [
    'ID container UAT',
    (v) => {
      v.Id = 'uat';
    },
  ],
  [
    'nama container UAT',
    (v) => {
      v.Name = '/tbpsr-f0a-postgres-1';
    },
  ],
  [
    'image berbeda',
    (v) => {
      v.Image = 'unknown';
    },
  ],
  [
    'volume UAT',
    (v) => {
      v.Mounts[0].Name = 'tbpsr-f0a_postgres-data';
    },
  ],
  [
    'network UAT',
    (v) => {
      v.NetworkSettings.Networks.tbpsr_f0a = {};
    },
  ],
  [
    'akses semua jaringan',
    (v) => {
      v.NetworkSettings.Ports['5432/tcp'][0].HostIp = '0.0.0.0';
    },
  ],
  [
    'run lain',
    (v) => {
      v.Config.Labels['tbpsr.review-run'] = 'other';
    },
  ],
  [
    'volume tambahan',
    (v) => {
      v.Mounts.push({ Type: 'volume', Name: 'other' });
    },
  ],
])
  test(`Operasi menolak ${name}`, () => {
    const value = fixture();
    change(value);
    assert.throws(() => assertOwnedContainer(value, expected));
  });
test('Pembersihan volume menolak target milik run lain', () => {
  assert.throws(() =>
    assertOwnedVolume(
      {
        Name: expected.volume,
        Labels: { 'tbpsr.purpose': 'local-review-disposable', 'tbpsr.review-run': 'other' },
      },
      expected,
    ),
  );
});
