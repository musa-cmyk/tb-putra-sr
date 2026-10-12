import { defineConfig, devices } from '@playwright/test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = process.env.LOCAL_REVIEW_BROWSER_OUTPUT;
if (!output || !resolve(output).startsWith(resolve(root, '.local/local-review') + '\\'))
  throw new Error('Laporan browser harus berada di folder uji lokal yang terpisah.');

export default defineConfig({
  testDir: resolve(root, 'e2e'),
  testMatch: ['pricing-foundation.spec.ts', 'customer-master-ui.spec.ts'],
  outputDir: resolve(output, 'results'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['json', { outputFile: resolve(output, 'browser-tests.json') }],
    ['html', { outputFolder: resolve(output, 'report'), open: 'never' }],
  ],
  use: { baseURL: 'http://127.0.0.1:3187', trace: 'retain-on-failure' },
  webServer: {
    command:
      'node apps/operations-web/node_modules/next/dist/bin/next dev apps/operations-web --hostname 127.0.0.1 --port 3187',
    cwd: root,
    url: 'http://127.0.0.1:3187/login',
    reuseExistingServer: false,
    env: { INTERNAL_API_BASE: 'http://127.0.0.1:1', NODE_ENV: 'development' },
    timeout: 120_000,
  },
  projects: [
    {
      name: 'desktop-1280',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    { name: 'tablet-820', use: { viewport: { width: 820, height: 1180 } } },
    { name: 'phone-360', use: { viewport: { width: 360, height: 800 } } },
  ],
});
