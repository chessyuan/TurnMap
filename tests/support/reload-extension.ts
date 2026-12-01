import { expect, type BrowserContext } from '@playwright/test';

/** Load the current unpacked build while preserving the dedicated QA profile and its IndexedDB. */
export async function reloadBuiltExtension(context: BrowserContext) {
  const page = await context.newPage();
  try {
    await page.goto('chrome://extensions/');
    const card = page.locator('extensions-item').filter({ has: page.getByRole('heading', { name: 'TurnMap', exact: true }) });
    await expect(card).toBeVisible();
    const mode = page.locator('extensions-toolbar #devMode');
    if (!(await mode.isChecked())) await mode.click();
    // Chromium may retain an older worker if two unpacked builds share a
    // manifest version. Reload only TurnMap, using the normal developer UI.
    await card.locator('#dev-reload-button').click();
    const url = 'https://chatgpt.com/turnmap-test-bootstrap';
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>TurnMap QA</title>' }));
    await expect(async () => {
      await page.goto(url);
      await page.locator('turnmap-extension-root').waitFor({ state: 'attached', timeout: 1_000 });
    }).toPass({ intervals: [250, 500, 1_000], timeout: 10_000 });
  } finally {
    await page.close();
  }
}
