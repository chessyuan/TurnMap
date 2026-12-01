import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test as base, type BrowserContext } from '@playwright/test';
import { CHROMIUM_SAFETY_ARGUMENT } from './chromium';
import { reloadBuiltExtension } from './reload-extension';

// One reusable profile per worktree and worker slot, including across test runs.
export const test = base.extend<object, { extensionContext: BrowserContext }>({
  extensionContext: [async ({ playwright }, use, workerInfo) => {
    const profile = resolve('.turnmap-test', 'profiles', String(workerInfo.parallelIndex));
    const extension = resolve('dist');
    await mkdir(profile, { recursive: true });
    const context = await playwright.chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      args: [
        CHROMIUM_SAFETY_ARGUMENT,
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension,
      ],
    });
    try {
      await context.route(/^https?:\/\//, (route) => route.abort());
      await reloadBuiltExtension(context);
      await use(context);
    } finally {
      await context.close();
    }
  }, { scope: 'worker' }],
  context: async ({ extensionContext }, use) => {
    await use(extensionContext);
  },
  page: async ({ context }, use) => {
    const page = await context.newPage();
    try {
      await use(page);
    } finally {
      await page.close();
    }
  },
});

export { expect } from '@playwright/test';
