import { afterEach, expect, it, vi } from 'vitest';
import { READ_CONTEXT } from '../../../src/entrypoints/protocol';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('the registered toolbar action launches a popup bound only to a responding ChatGPT tab', async () => {
  const launch = vi.fn(async (_details: chrome.windows.CreateData) => ({}));
  const readContext = vi.fn().mockResolvedValueOnce({ conversationId: 'active-chat' }).mockRejectedValueOnce(new Error('No listener'));
  const registration = vi.fn<(handler: (tab: chrome.tabs.Tab) => Promise<void>) => void>();
  vi.stubGlobal('chrome', {
    runtime: { getURL: (path: string) => 'chrome-extension://test/' + path,
      onConnect: { addListener: vi.fn() }, onMessage: { addListener: vi.fn() } },
    action: { onClicked: { addListener: registration } }, tabs: { sendMessage: readContext }, windows: { create: launch },
  });
  await import('../../../src/entrypoints/background');
  const clicked = registration.mock.calls[0]![0];
  const tab = { id: 41, incognito: false } as chrome.tabs.Tab;
  await clicked(tab);
  expect(readContext).toHaveBeenCalledWith(41, READ_CONTEXT, { frameId: 0 });
  expect(launch.mock.calls[0]![0]).toMatchObject({ type: 'popup', width: 560, height: 700,
    url: 'chrome-extension://test/options.html?sourceTab=41#section=settings&conversation=active-chat' });
  await clicked({ ...tab, id: 42, incognito: true });
  expect(launch.mock.calls[1]![0]).toMatchObject({ type: 'popup', incognito: true, url: 'chrome-extension://test/options.html#section=settings' });
});
