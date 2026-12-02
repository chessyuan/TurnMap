import { expect, test } from '../../support/extension';
import { DATA_VERSION } from '../../../src/background/database';
import project from '../../../package.json' with { type: 'json' };

const fixture = { contentType: 'text/html', body: '<!doctype html><title>TurnMap fixture</title><main></main>' };

test('loads the packaged worker, opens extension IndexedDB and mounts one Shadow Root', async ({ page, context }) => {
  await page.goto('chrome://version/');
  await expect(page.locator('body')).toContainText(/--disable-features=[^\s"]*\bAutofillAiWalletPrivatePasses\b/);
  await page.route('https://chatgpt.com/**', (route) => route.fulfill(fixture));
  await page.goto('https://chatgpt.com/c/turnmap-fixture');
  const host = page.locator('turnmap-extension-root');
  await expect(host).toHaveCount(1);
  expect(await host.evaluate((element) => element.shadowRoot?.mode)).toBe('open');
  const webDatabases = await page.evaluate(() => indexedDB.databases());
  expect(webDatabases.map((db) => db.name)).not.toContain('turnmap');

  const worker = context.serviceWorkers().find((item) => new URL(item.url()).pathname === '/background.js');
  if (!worker) throw new Error('The packaged extension service worker is missing');
  const result = await worker.evaluate(async (version) => {
    const databases = await indexedDB.databases();
    if (!databases.some((db) => db.name === 'turnmap' && db.version === version)) {
      throw new Error('The extension did not initialize the database');
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('turnmap');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const stores = Array.from(db.objectStoreNames);
      const tx = db.transaction(stores, 'readonly');
      const keys = Object.fromEntries(stores.map((name) => [name, tx.objectStore(name).keyPath]));
      const { name, version } = chrome.runtime.getManifest();
      return { name, version, id: chrome.runtime.id, protocol: location.protocol, keys };
    } finally {
      db.close();
    }
  }, DATA_VERSION);
  expect(result).toMatchObject({
    name: 'TurnMap', version: project.version, protocol: 'chrome-extension:',
    keys: {
      conversations: 'conversationId',
      messages: ['conversationId', 'messageId'],
      bookmarks: ['conversationId', 'messageId'],
      headingBookmarks: ['conversationId', 'messageId', 'headingId'],
      topicGroups: ['conversationId', 'id'],
      promptTemplates: 'id',
    },
  });
  await page.goto('chrome://extensions/?id=' + result.id);
  const details = page.locator('extensions-detail-view');
  await expect(details.getByText(project.version, { exact: true })).toBeVisible();
  await expect(details.getByText(result.id, { exact: true })).toBeVisible();
  console.info('TurnMap verified in chrome://extensions:', result.version, result.id);
});

test('leaves an unrelated origin without an extension host', async ({ page }) => {
  await page.route('https://turnmap.example/**', (route) => route.fulfill(fixture));
  await page.goto('https://turnmap.example/');
  await expect(page.locator('turnmap-extension-root')).toHaveCount(0);
});

test('displays the packaged conversation icon in the Chromium extension manager', async ({ page }) => {
  await page.goto('chrome://extensions/');
  const card = page.locator('extensions-item').filter({ has: page.getByRole('heading', { name: 'TurnMap', exact: true }) });
  const icon = card.locator('img').first();
  await expect(icon).toBeVisible();

  // Chromium supplies the management card with its own rendition of the installed icon.
  const colors = await icon.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const colors = new Set<string>();
    for (let offset = 0; offset < data.length; offset += 4) {
      const [r = 0, g = 0, b = 0, a = 0] = data.subarray(offset, offset + 4);
      if (a < 220) continue;
      if (b > r + 60 && b > g + 45) colors.add('blue');
      if (g > r + 55 && g > b + 30) colors.add('green');
      if (r > g + 70 && r > b + 70) colors.add('red');
      if (r > 200 && g > 145 && b < 75) colors.add('yellow');
    }
    return [...colors].sort();
  });
  expect(colors).toEqual(['blue', 'green', 'red', 'yellow']);
});
