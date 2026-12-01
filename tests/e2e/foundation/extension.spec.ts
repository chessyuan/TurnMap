import { expect, test } from '../../support/extension';
import { DATA_VERSION } from '../../../src/background/database';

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
      return { name: chrome.runtime.getManifest().name, protocol: location.protocol, keys };
    } finally {
      db.close();
    }
  }, DATA_VERSION);
  expect(result).toMatchObject({
    name: 'TurnMap', protocol: 'chrome-extension:',
    keys: {
      conversations: 'conversationId',
      messages: ['conversationId', 'messageId'],
      bookmarks: ['conversationId', 'messageId'],
      headingBookmarks: ['conversationId', 'messageId', 'headingId'],
      topicGroups: ['conversationId', 'id'],
      promptTemplates: 'id',
    },
  });
});

test('leaves an unrelated origin without an extension host', async ({ page }) => {
  await page.route('https://turnmap.example/**', (route) => route.fulfill(fixture));
  await page.goto('https://turnmap.example/');
  await expect(page.locator('turnmap-extension-root')).toHaveCount(0);
});
