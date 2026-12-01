import { defineConfig } from '@playwright/test';
import { CHROMIUM_SAFETY_ARGUMENT } from './tests/support/chromium';

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  retries: 0,
  maxFailures: 1,
  timeout: 30_000,
  use: { launchOptions: { args: [CHROMIUM_SAFETY_ARGUMENT] } },
  reporter: 'list',
});
