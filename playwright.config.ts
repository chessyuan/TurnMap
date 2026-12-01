import { defineConfig } from '@playwright/test';
import { CHROMIUM_SAFETY_ARGUMENT } from './tests/support/chromium';

export default defineConfig({
  testDir: './tests',
  testMatch: ['**/e2e/**/*.test.ts', '**/*.spec.ts', '**/*.e2e.ts'],
  workers: 1,
  retries: 0,
  maxFailures: 1,
  timeout: 30_000,
  use: { launchOptions: { args: [CHROMIUM_SAFETY_ARGUMENT] } },
  reporter: 'list',
});
