import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page, Worker } from '@playwright/test';
import { expect, test } from '../support/extension';
import { button, conversationId, openConversation } from '../e2e/integration/conversation';

async function listAccount(page: Page, id: string) {
  await page.route('https://chatgpt.com/api/auth/session', route => route.fulfill({ json: { accessToken: 'test-session' } }));
  await page.route('https://chatgpt.com/backend-api/conversations?*', route => {
    const archived = new URL(route.request().url()).searchParams.get('is_archived') === 'true';
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    return route.fulfill({ json: { items: !archived && offset === 0 ? [{ id, title: '来源窗口里的对话' }] : [], has_more: false } });
  });
  await page.route('https://chatgpt.com/backend-api/gizmos/snorlax/sidebar*', route => route.fulfill({ json: { items: [], cursor: null } }));
}

const accountOption = (page: Page, id: string) =>
  page.getByLabel('导出会话', { exact: true }).locator('option[value="' + id + '"]');

test('discovers the ChatGPT source from a standalone options window with no opener', async ({ page, context }) => {
  const remote = conversationId();
  await openConversation(page, conversationId());
  await listAccount(page, remote);
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))!;
  const next = context.waitForEvent('page');
  await worker.evaluate(() => chrome.windows.create({ type: 'popup', url: chrome.runtime.getURL('options.html#section=export') }));
  const options = await next;
  try {
    await expect(accountOption(options, remote)).toHaveCount(1, { timeout: 4500 });
  } finally { await options.close(); }
});

async function owningWindow(worker: Worker, page: Page) {
  const handle = await page.context().newCDPSession(page);
  try {
    const { targetInfo } = await handle.send('Target.getTargetInfo');
    const { windowId } = await handle.send('Browser.getWindowForTarget', { targetId: targetInfo.targetId });
    return await worker.evaluate(id => chrome.windows.get(id), windowId);
  } finally { await handle.detach(); }
}

test('opens a compact tool window bound to its originating chat even when a second workspace is open', async ({ page, context }) => {
  const original = conversationId(), another = conversationId();
  await openConversation(page, conversationId());
  await listAccount(page, original);
  const other = await context.newPage();
  await openConversation(other, conversationId());
  await listAccount(other, another);
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))!;
  // Playwright applies its emulated viewport to new pages after the window is created.
  // Read Chrome's actual creation event before its bounds are resized by the test runner.
  const created = worker.evaluate(() => new Promise<{ width?: number; height?: number }>(resolve => {
    function onWindow(win: chrome.windows.Window) {
      if (win.type !== 'popup') return;
      chrome.windows.onCreated.removeListener(onWindow);
      resolve({ ...(win.width !== undefined && { width: win.width }), ...(win.height !== undefined && { height: win.height }) });
    }
    chrome.windows.onCreated.addListener(onWindow);
  }));
  const next = context.waitForEvent('page');
  await button(page, '插件设置').click();
  const options = await next;
  try {
    const window = await owningWindow(worker, options);
    expect(window.type).toBe('popup');
    expect(window.id).not.toBe((await owningWindow(worker, page)).id);
    const bounds = await created;
    expect(bounds.width).toBe(560);
    expect(bounds.height).toBeGreaterThan(300);
    expect(bounds.height).toBeLessThanOrEqual(700); // The desktop can clamp to its work area.
    await options.getByRole('link', { name: '导出', exact: true }).click();
    await expect(accountOption(options, original)).toHaveCount(1);
    await expect(accountOption(options, another)).toHaveCount(0);
    await options.reload();
    await expect(accountOption(options, original)).toHaveCount(1);
    await page.close();
    await button(options, '刷新账号列表').click();
    await expect(accountOption(options, original)).toHaveCount(0);
    await expect(accountOption(options, another)).toHaveCount(0);
  } finally { await options.close(); await other.close(); }
});

test('the extension opens from a genuinely installed standalone web app and reads that app’s catalog', async ({ page, context }) => {
  const id = conversationId();
  const icon = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#265848';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  });
  // Chrome needs a trusted origin for installation. Only this loopback app uses
  // the network. The ChatGPT page and all account replies below are fixtures.
  const manifest = { id: '/app', start_url: '/app', scope: '/', name: 'TurnMap QA ' + id, display: 'standalone',
    icons: [{ src: icon, sizes: '256x256', type: 'image/png' }] };
  const server = createServer((request, response) => {
    if (request.url === '/manifest.webmanifest') {
      response.writeHead(200, { 'content-type': 'application/manifest+json' }).end(JSON.stringify(manifest));
    } else response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end('<!doctype html><title>TurnMap PWA QA</title><link rel="manifest" href="/manifest.webmanifest">');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const route = origin + '/**';
  await context.route(route, request => request.continue());
  const url = origin + '/app';
  await page.goto(url);
  const browser = await context.newCDPSession(page);
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/background.js'))!;
  let installed = false;
  let options: Page | undefined;
  let app: Page | undefined;
  try {
    expect((await browser.send('Page.getAppManifest')).errors).toEqual([]);
    expect((await browser.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);
    await browser.send('PWA.install', { manifestId: url });
    installed = true;
    await browser.send('PWA.changeAppUserSettings', { manifestId: url, displayMode: 'standalone' });
    const opened = context.waitForEvent('page');
    await browser.send('PWA.launch', { manifestId: url });
    app = await opened;
    await app.waitForURL(url);
    await expect.poll(() => app!.evaluate(() => matchMedia('(display-mode: standalone)').matches)).toBe(true);
    expect((await owningWindow(worker, app)).id).not.toBe((await owningWindow(worker, page)).id);
    await page.goto('about:blank');
    const appWindow = (await owningWindow(worker, app)).id;
    await openConversation(app, id);
    expect((await owningWindow(worker, app)).id).toBe(appWindow);
    const remote = conversationId();
    await listAccount(app, remote);
    const tool = context.waitForEvent('page');
    await button(app, '插件设置').click();
    options = await tool;
    await options.getByRole('link', { name: '导出', exact: true }).click();
    await expect(accountOption(options, remote)).toHaveCount(1);
    expect((await owningWindow(worker, options)).type).toBe('popup');
    expect((await owningWindow(worker, options)).id).not.toBe((await owningWindow(worker, app)).id);
  } finally {
    await options?.close();
    await app?.close();
    if (installed) await browser.send('PWA.uninstall', { manifestId: url });
    await browser.detach();
    await context.unroute(route);
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
});
