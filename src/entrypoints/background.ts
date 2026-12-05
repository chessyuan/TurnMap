import { DATA_VERSION, openDataService } from '../background/database';
import type { MessageRepository, Result, SearchService } from '../shared';
import { CANCEL_REQUEST, DATA_REQUEST, INDEX_PORT, OPEN_DATABASE, OPEN_OPTIONS, READ_CONTEXT, SETTINGS_PORT, failure, type DataCall, type DatabaseReady } from './protocol';
import { openFeaturePage } from './options-link';

type DataService = MessageRepository & SearchService;

let opening: ReturnType<typeof openDataService> | undefined;
function database() {
  opening ??= openDataService().then(result => {
    if (!result.ok) opening = undefined;
    return result;
  }).catch(() => {
    opening = undefined;
    return failure('STORAGE_FAILED', 'Could not open the extension database.');
  });
  return opening;
}

function fromChat(sender: chrome.runtime.MessageSender | undefined): boolean {
  return sender?.id === chrome.runtime.id && sender.frameId === 0 && sender.origin === 'https://chatgpt.com';
}

async function dispatch(data: DataService, call: DataCall, signal: AbortSignal): Promise<Result<unknown>> {
  switch (call.method) {
    case 'getIndex': return data.getIndex(call.input, signal);
    case 'getMessage': return data.getMessage(call.input, signal);
    case 'readMessages': return data.readMessages(call.input, signal);
    case 'search': return data.search(call.input, signal);
    case 'putBookmark': return data.putBookmark(call.input.target, call.input.note, signal);
    case 'removeBookmark': {
      const result = await data.removeBookmark(call.input, signal);
      return result.ok ? { ok: true, value: null } : result;
    }
    case 'putBookmarkDetails':
      if (data.putBookmarkDetails) return data.putBookmarkDetails(call.input.target, call.input.update, signal);
      break;
    case 'renameTopic':
      if (data.renameTopic) return data.renameTopic(call.input.conversationId, call.input.topicId, call.input.title, signal);
      break;
    case 'reorderTopics':
      if (data.reorderTopics) return data.reorderTopics(call.input.conversationId, call.input.topicIds, call.input.expectedRevision, signal);
      break;
    default: return failure('INVALID_INPUT', 'Unrecognized data request.');
  }
  return failure('UNAVAILABLE', 'This data service does not provide the requested operation.');
}

async function handle(call: DataCall | undefined, signal: AbortSignal): Promise<Result<unknown>> {
  const result = await database();
  if (!result.ok) return result;
  if (signal.aborted) return failure('ABORTED', 'Request cancelled.');
  const data: DataService = result.value;
  if (!call) {
    const settings = await result.value.getSettings(signal);
    if (!settings.ok) return settings;
    const ready: DatabaseReady = {
      version: DATA_VERSION,
      settings: settings.value,
      bookmarkDetails: typeof data.putBookmarkDetails === 'function',
      renameTopic: typeof data.renameTopic === 'function',
      reorderTopics: typeof data.reorderTopics === 'function',
    };
    return { ok: true, value: ready };
  }
  if (call.method === 'finishCapture') {
    const windows = call.input;
    const id = windows?.[0]?.metadata?.conversationId;
    if (!Array.isArray(windows) || !id || windows.some((window, i) =>
      window?.metadata?.conversationId !== id || window.branchCheck ||
      (i > 0 && window.observedAt <= windows[i - 1]!.observedAt))) {
      return failure('INVALID_INPUT', 'Invalid capture handoff.');
    }
    // Apply in capture order, using the same transaction and timestamp guards as ordinary live writes.
    for (const window of windows) {
      const written = await data.applySnapshot(window, signal);
      if (!written.ok && (written.error.code !== 'ORDER_CONFLICT' || window.branchSwitch)) return written;
    }
    await result.value.resumeIndex(id, signal);
    return { ok: true, value: null };
  }
  if (call.method === 'applySnapshot') {
    const written = await data.applySnapshot(call.input, signal);
    if (!written.ok) return written;
    // Indexing uses another transaction. A later cancellation or index failure
    // cannot undo the acknowledged snapshot. B recovers pending rows on reopen.
    const indexed = await result.value.resumeIndex(written.value.conversationId, signal)
      .catch(() => failure('STORAGE_FAILED', 'The search index could not be updated.'));
    if (!indexed.ok && indexed.error.code !== 'ABORTED') console.warn('TurnMap search indexing deferred', indexed.error.code);
    return written;
  }
  return dispatch(data, call, signal);
}

const running = new Map<string, AbortController>();
chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (!fromChat(sender)) return;
  if (raw === OPEN_DATABASE) {
    void handle(undefined, new AbortController().signal).then(respond);
    return true;
  }
  if (!raw || typeof raw !== 'object' || !('channel' in raw)) return;
  if (raw.channel === OPEN_OPTIONS && 'section' in raw) {
    void openFeaturePage(raw.section, 'context' in raw ? raw.context : null, sender.tab).then(respond);
    return true;
  }
  if (!('id' in raw) || typeof raw.id !== 'string') return;
  const key = JSON.stringify([sender.tab?.id, sender.documentId, raw.id]);
  if (raw.channel === CANCEL_REQUEST) {
    running.get(key)?.abort();
    respond(true);
    return;
  }
  if (raw.channel !== DATA_REQUEST) return;
  if (!('call' in raw) || !raw.call || typeof raw.call !== 'object' || !('input' in raw.call) || !('method' in raw.call)) {
    respond(failure('INVALID_INPUT', 'Malformed data request.'));
    return;
  }
  if (running.has(key)) { respond(failure('BUSY', 'Request already in flight.')); return; }
  const ctrl = new AbortController();
  running.set(key, ctrl);
  void handle(raw.call as DataCall, ctrl.signal)
    .catch(() => failure('UNAVAILABLE', 'The worker could not confirm this operation.'))
    .then(respond).finally(() => running.delete(key));
  return true;
});

chrome.runtime.onConnect.addListener(port => {
  if ((port.name !== INDEX_PORT && port.name !== SETTINGS_PORT) || !fromChat(port.sender)) { port.disconnect(); return; }
  const ctrl = new AbortController();
  port.onDisconnect.addListener(() => ctrl.abort());
  const subscribe = async (id: unknown) => {
    port.onMessage.removeListener(subscribe);
    try {
      const result = await database();
      if (ctrl.signal.aborted) return;
      if (!result.ok) { port.postMessage(result); return; }
      if (port.name === INDEX_PORT && (typeof id !== 'string' || !id.trim())) {
        port.postMessage(failure('INVALID_INPUT', 'Missing conversation ID.'));
        return;
      }
      const stream = port.name === SETTINGS_PORT ? result.value.watchSettings(ctrl.signal) : result.value.watchIndex(id as string, ctrl.signal);
      for await (const next of stream) {
        if (ctrl.signal.aborted) return;
        port.postMessage(next);
        if (!next.ok) return;
      }
    } catch {
      // The other end may have gone away while an IDB transaction was settling.
    } finally {
      ctrl.abort();
      port.disconnect();
    }
  };
  port.onMessage.addListener(subscribe);
});

chrome.action.onClicked.addListener(async tab => {
  const context = tab.id === undefined ? null :
    await chrome.tabs.sendMessage(tab.id, READ_CONTEXT, { frameId: 0 }).catch(() => null);
  await openFeaturePage('settings', context, tab, context != null);
});
