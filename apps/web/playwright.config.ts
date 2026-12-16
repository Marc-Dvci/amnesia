import { defineConfig, devices } from '@playwright/test';

const port = 4174;

/** Browser tests against the production build, served with the same headers as the live page. */
export default defineConfig({
  testDir: 'e2e',
  // Named *.e2e.ts so vitest, which picks up *.test.* and *.spec.*, leaves them to Playwright.
  testMatch: '**/*.e2e.ts',
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: 'coverage/e2e-results.json' }]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: { command: `node scripts/serve.mjs ${port}`, url: `http://127.0.0.1:${port}`, reuseExistingServer: false },
});
