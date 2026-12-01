import { createChatGPTAdapter } from '../content/adapters/chatgpt';
import { mountPanel } from '../content/ui/panel';
import { mountRail } from '../content/ui/rail';
import type { Result } from '../shared';
import { ensureHost } from '../ui/host';
import { createDataClient } from './data-client';
import { createNavigation } from './navigation';
import { OPEN_DATABASE, type DatabaseReady } from './protocol';

async function start() {
  const ready: Result<DatabaseReady> = await chrome.runtime.sendMessage(OPEN_DATABASE);
  if (!ready.ok) { console.warn('TurnMap database unavailable', ready.error.code); return; }
  const data = createDataClient(ready.value);
  const adapter = createChatGPTAdapter(document);
  const host = ensureHost(document);
  let lastPath: string | undefined;
  let session: AbortController | undefined;
  let timer: number | undefined;

  function refresh() {
    if (lastPath === location.pathname) return;
    lastPath = location.pathname;
    session?.abort();
    session = new AbortController();
    const { signal } = session;
    void adapter.currentConversation(signal).then(async page => {
      if (signal.aborted || !page.ok || !page.value) return;
      const id = page.value.conversationId;
      const navigation = createNavigation(id, adapter, data);
      const services = { repository: data, search: data, navigation };
      mountRail(host, id, services, signal);
      mountPanel(host, id, services, signal);
      const result = await navigation.capture(id, signal);
      if (!signal.aborted && !result.ok && result.error.code !== 'CONVERSATION_CHANGED') {
        console.warn('TurnMap capture stopped', result.error.code);
      }
    }).catch(() => { if (!signal.aborted) console.warn('TurnMap conversation unavailable'); });
  }

  // The Navigation API also reports same-document pushState/replaceState.
  const pageNavigation = (window as Window & { navigation?: EventTarget }).navigation;
  pageNavigation?.addEventListener('currententrychange', refresh);
  window.addEventListener('popstate', refresh);
  const resume = () => {
    refresh();
    if (!pageNavigation && timer === undefined) timer = window.setInterval(refresh, 500);
  };
  window.addEventListener('pagehide', () => {
    session?.abort();
    lastPath = undefined;
    window.clearInterval(timer);
    timer = undefined;
  });
  window.addEventListener('pageshow', resume);
  resume();
}

void start().catch(() => console.warn('TurnMap could not initialize the extension.'));
