import { defineConfig } from '@playwright/test';
import base from '../../playwright.config';

export default defineConfig({
  ...base,
  testDir: '..',
  testMatch: ['**/e2e/foundation/*.spec.ts', '**/data/*.spec.ts'],
});
