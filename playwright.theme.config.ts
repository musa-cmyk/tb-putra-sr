import { defineConfig } from '@playwright/test';

const run = process.env.THEME_REVIEW_RUN;
if (!run || !/^[0-9]{4}-[a-zA-Z0-9-]+$/.test(run))
  throw new Error('Jalankan tools/local-review/verify-theme-variants.mjs untuk bukti terisolasi.');

export default defineConfig({
  testDir: './e2e',
  testMatch: 'admin-theme-variants.spec.ts',
  outputDir: `./.local/theme-variants/${run}/test-results`,
  reporter: [['json', { outputFile: `.local/theme-variants/${run}/results.json` }], ['list']],
  timeout: 90000,
  workers: 1,
  retries: 0,
  use: { baseURL: 'http://127.0.0.1:13731', trace: 'off', serviceWorkers: 'block' },
  webServer: {
    command:
      'node apps/operations-web/node_modules/next/dist/bin/next start apps/operations-web --hostname 127.0.0.1 --port 13731',
    url: 'http://127.0.0.1:13731/login',
    reuseExistingServer: false,
    env: { INTERNAL_API_BASE: 'http://127.0.0.1:13732', NEXT_TELEMETRY_DISABLED: '1' },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 900 } } },
    { name: 'mobile-360', use: { viewport: { width: 360, height: 900 } } },
  ],
});
