/** End to end on a phone-sized screen (design section 14). Run `pnpm build` first. */
import { defineConfig, devices } from '@playwright/test';

const ci = process.env.CI !== undefined;

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  // One server and one signup allowance for all of them.
  workers: 1,
  forbidOnly: ci,
  reporter: 'list',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://localhost:3000',
    // CI installs Playwright's Chromium; a Windows PC already has Edge.
    channel: ci ? 'chromium' : 'msedge',
    launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
    trace: 'retain-on-failure',
  },
  webServer: [
    { command: 'node api.mjs', url: 'http://localhost:8080/api/health', reuseExistingServer: !ci },
    { command: 'node ../apps/hub/dist/main.js', port: 8081, reuseExistingServer: !ci },
    {
      command: 'pnpm --filter @krikbuzz/web start',
      url: 'http://localhost:3000',
      reuseExistingServer: !ci,
    },
  ],
});
