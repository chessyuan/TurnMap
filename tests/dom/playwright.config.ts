import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';

export default defineConfig(base, {
  testDir: '..',
  testMatch: ['**/dom/*.spec.ts', '**/e2e/**/*.spec.ts'],
});
