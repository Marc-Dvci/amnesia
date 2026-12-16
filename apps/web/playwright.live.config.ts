import { defineConfig, devices } from '@playwright/test';

/**
 * One payment on the live page, over the real mixnet and BSC testnet. Run by hand, never in CI:
 * LIVE_URL=https://amnesia-wallet.pages.dev pnpm --filter @amnesia/web e2e:live
 * With EXIT=1 the run takes its deposit back instead of paying (results/browser/live-exit.json).
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.live.ts',
  timeout: 15 * 60_000,
  workers: 1,
  forbidOnly: true,
  reporter: [['list']],
  use: { baseURL: process.env.LIVE_URL ?? 'https://amnesia-wallet.pages.dev', viewport: { width: 1440, height: 1000 }, trace: 'off' },
  projects: [
    {
      name: 'chromium',
      // Film captures (SHOTS_DIR) are taken at 2x.
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOTS_DIR ? 2 : 1 },
    },
  ],
});
