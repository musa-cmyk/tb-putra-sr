import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results/f0-a',
  reporter: [['html', { outputFolder: 'playwright-report/f0-a', open: 'never' }], ['list']],
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    // SPLASH-01: the opening screen then closes at once; e2e/splash-ui.spec.ts plays it in full.
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer:
    process.env.PLAYWRIGHT_EXTERNAL_SERVER === '1'
      ? undefined
      : [
          {
            command:
              'node apps/operations-web/node_modules/next/dist/bin/next dev apps/operations-web --hostname 127.0.0.1 --port 3000',
            url: 'http://127.0.0.1:3000/login',
            reuseExistingServer: !process.env.CI,
            env: { INTERNAL_API_BASE: 'http://127.0.0.1:4000' },
          },
          {
            command:
              'node apps/public-web/node_modules/next/dist/bin/next dev apps/public-web --hostname 127.0.0.1 --port 3001',
            // The F0-A public root intentionally returns 404 for every unknown host.
            // Next's image endpoint returns a readiness-safe 400 once the server is up.
            url: 'http://127.0.0.1:3001/_next/image',
            reuseExistingServer: !process.env.CI,
          },
        ],
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-360', use: { viewport: { width: 360, height: 640 } } },
  ],
});
