import { createChatGPTAdapter } from '../content/adapters/chatgpt';
import { readDirectoryPage } from '../content/adapters/chatgpt/account-history';
import { ConversationDirectory } from '../content/adapters/chatgpt/turn-directory';
import { mountPanel } from '../content/ui/panel';
import { mountRail } from '../content/ui/rail';
import { DEFAULT_SETTINGS, type MessageRepository, type NavigationItem, type PanelController, type TurnMapSettings } from '../shared';
import { ensureHost } from '../ui/host';
import { createDataClient, finishPageCapture, openWorkerDatabase } from './data-client';
import { pageCapture } from './page-capture';
import { createNavigation } from './navigation';
import { branchCapture, branchPages } from './branch-capture';
import { watchSettings } from './index-feed';
import { requestOptions } from './options-link';
import { registerHistoryPort } from './history-port';
import { READ_CONTEXT } from './protocol';

function railPreferences(s: TurnMapSettings) {
  return { side: s.side, hidden: !s.railVisible, theme: s.theme, messageRole: s.messageRole,
    density: s.density, previewEnabled: s.previewEnabled, previewLength: s.previewLength };
}

function shortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.getModifierState('AltGraph') ||
    event.composedPath().some(node => node instanceof HTMLElement &&
      (node.isContentEditable || node.matches('input, textarea, select, [role="textbox"]')))) return null;
  const value = event.code.match(/^(?:Key([A-Z])|Digit([0-9]))$/u);
  const key = value?.[1] ?? value?.[2] ?? event.key.toUpperCase();
  if (!/^[A-Z0-9]$/u.test(key) || !(event.ctrlKey || event.altKey || event.metaKey)) return null;
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', key].filter(Boolean).join('+');
}

async function start() {
  const ready = await openWorkerDatabase();
  if (!ready.ok) { console.warn('TurnMap database unavailable', ready.error.code); return; }
  const data = createDataClient(ready.value);
  let directory: ConversationDirectory | undefined;
  let indexed: readonly NavigationItem[] = [];
  const adapter = createChatGPTAdapter(document, async (id, signal, messageId) => {
    // The rail already holds an ordered snapshot. Rebuilding that entire index
    // from IndexedDB can stall behind a writer just as the worker wakes up.
    if (id === currentId && directory) {
      const items = directory.has(messageId) ? directory.seekOrder(indexed) : indexed;
      if (items.some(row => row.messageId === messageId)) {
        return { ok: true, value: items.map(item => item.messageId) };
      }
    }
    const index = await data.getIndex(id, signal);
    if (!index.ok) return index;
    const local = index.value?.items ?? [];
    const items = id === currentId && directory?.has(messageId) ? directory.seekOrder(local) : local;
    return { ok: true, value: items.map(item => item.messageId) };
  });
  const host = ensureHost(document);
  let settings = ready.value.settings ?? DEFAULT_SETTINGS;
  let settingsLife: AbortController | undefined;
  let currentPanel: PanelController | undefined;
  let currentRail: ReturnType<typeof mountRail> | undefined;
  let currentId: string | undefined;
  let lastPath: string | undefined;
  let session: AbortController | undefined;
  let finishCapture: (() => void) | undefined;
  let timer: number | undefined;

  function refresh() {
    if (lastPath === location.pathname) return;
    lastPath = location.pathname;
    finishCapture = undefined;
    session?.abort();
    directory = undefined;
    indexed = [];
    currentPanel = currentRail = currentId = undefined;
    session = new AbortController();
    const { signal } = session;
    void adapter.currentConversation(signal).then(async page => {
      if (signal.aborted || !page.ok || !page.value) return;
      const id = page.value.conversationId;
      currentId = id;
      const batch = () => settings.directoryBatchSize ?? DEFAULT_SETTINGS.directoryBatchSize;
      const pages = branchPages(id, batch);
      const turns = directory = new ConversationDirectory(id, batch(), signal, pages.read);
      turns.setSilentRefresh(document, settings.railVisible && settings.silentDirectoryRefresh !== false);
      const observe = turns.observeSnapshot.bind(turns);
      const applySnapshot = branchCapture({ repository: data, adapter, observe,
        head: pages.head, read: readDirectoryPage });
      const capture = pageCapture(applySnapshot, observe, finishPageCapture);
      finishCapture = capture.finish;
      const railIndex: Pick<MessageRepository, 'watchIndex'> = {
        async *watchIndex(key, life) {
          for await (const update of data.watchIndex(key, life)) {
            if (signal.aborted || life.aborted) return;
            if (update.ok && (!update.value || update.value.conversationId === id)) indexed = update.value?.items ?? [];
            yield update;
          }
        },
      };
      const navigation = createNavigation(id, adapter, data, target =>
        (!target.headingId && turns.has(target.messageId)) || indexed.some(row =>
          row.messageId === target.messageId && (!target.headingId || row.headings?.some(h => h.id === target.headingId))),
      capture, capture.observe);
      const services = { repository: data, search: data, navigation, directory: turns, openOptions: requestOptions };
      currentRail = mountRail(host, id, { ...services, repository: railIndex }, signal, railPreferences(settings));
      currentPanel = mountPanel(host, id, services, signal) || undefined;
      currentPanel?.setPreferences(settings);
      if (settings.railVisible) turns.start();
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
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id === chrome.runtime.id && message === READ_CONTEXT) {
      void adapter.currentConversation().then(page => respond(page.ok && page.value ? { conversationId: page.value.conversationId } : {}));
      return true;
    }
  });
  document.addEventListener('keydown', event => {
    const chord = shortcut(event);
    if (!chord) return;
    if (chord === settings.openSearchShortcut && currentPanel) {
      event.preventDefault(); currentPanel.openSearch();
    } else if (chord === settings.openSettingsShortcut) {
      event.preventDefault(); void requestOptions('settings', currentId ? { conversationId: currentId } : {});
    }
  });
  async function followSettings(signal: AbortSignal) {
    for await (const result of watchSettings(signal)) {
      if (signal.aborted || !result.ok) return;
      settings = result.value;
      directory?.setBatchSize(settings.directoryBatchSize ?? DEFAULT_SETTINGS.directoryBatchSize);
      directory?.setSilentRefresh(document, settings.railVisible && settings.silentDirectoryRefresh !== false);
      if (settings.railVisible) directory?.start();
      currentRail?.setPreferences(railPreferences(settings));
      currentPanel?.setPreferences(settings);
    }
  }
  const resume = () => {
    refresh();
    if (!settingsLife && ready.value.settings) {
      settingsLife = new AbortController();
      void followSettings(settingsLife.signal);
    }
    if (!pageNavigation && timer === undefined) timer = window.setInterval(refresh, 500);
  };
  window.addEventListener('pagehide', () => {
    finishCapture?.();
    finishCapture = undefined;
    session?.abort();
    settingsLife?.abort();
    settingsLife = undefined;
    directory = undefined;
    indexed = [];
    currentPanel = currentRail = currentId = undefined;
    lastPath = undefined;
    window.clearInterval(timer);
    timer = undefined;
  });
  window.addEventListener('pageshow', resume);
  resume();
}

registerHistoryPort();
void start().catch(() => console.warn('TurnMap could not initialize the extension.'));
