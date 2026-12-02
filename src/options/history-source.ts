import type { ConversationHistorySource, ConversationMetadata, HistoryCatalog, HistoryTranscript, Result } from '../shared';
import { failure, HISTORY_PORT, HISTORY_PROBE, type HistoryCall } from '../entrypoints/protocol';
import { createFileHistory } from './history-archive';

const cancelled = () => failure('ABORTED', '已取消读取历史。');
const noChat = (bound = false) => failure('UNAVAILABLE', bound
  ? '打开这个小窗的 ChatGPT 页面已关闭或无法连接。请在原应用或聊天页刷新后重新打开插件，也可以读取官方导出文件。'
  : '请在此浏览器的应用窗口或标签页打开 ChatGPT。如果应用已打开，请刷新原页面，再刷新账号目录。也可以读取官方导出文件。');

async function findChat(source?: number): Promise<number | undefined> {
  const current = await chrome.tabs.getCurrent();
  const incognito = current?.incognito ?? chrome.extension.inIncognitoContext;
  const probe = async (id: number) => {
    try { return await chrome.tabs.sendMessage(id, HISTORY_PROBE, { frameId: 0 }) === HISTORY_PORT; }
    catch { return false; }
  };
  if (source !== undefined) {
    const tab = await chrome.tabs.get(source).catch(() => undefined);
    return tab && tab.incognito === incognito && await probe(source) ? source : undefined;
  }
  if (current?.openerTabId !== undefined && await probe(current.openerTabId)) return current.openerTabId;
  const candidates = (await chrome.tabs.query({})).filter(tab => tab.incognito === incognito);
  candidates.sort((a, b) => Number(b.windowId === current?.windowId) - Number(a.windowId === current?.windowId)
    || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  for (const tab of candidates) {
    if (tab.id !== undefined && tab.id !== current?.id && !tab.discarded && await probe(tab.id)) return tab.id;
  }
  return undefined;
}

function request<T>(tabId: number, call: HistoryCall, signal: AbortSignal, bound: boolean): Promise<Result<T>> {
  if (signal.aborted) return Promise.resolve(cancelled());
  return new Promise(resolve => {
    const port = chrome.tabs.connect(tabId, { name: HISTORY_PORT, frameId: 0 });
    const parts: string[] = [];
    let settled = false;
    function finish(value: Result<T>) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      port.disconnect();
      resolve(value);
    }
    const abort = () => finish(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish(noChat(bound)); });
    port.onMessage.addListener((part: { done?: boolean; text?: string }) => {
      if (typeof part?.text === 'string') { parts.push(part.text); return; }
      if (part?.done) {
        try {
          const result = JSON.parse(parts.join('')) as Result<T>;
          if (typeof result?.ok === 'boolean') { finish(result); return; }
        } catch { /* A truncated transfer cannot certify a full conversation. */ }
      }
      finish(failure('UNAVAILABLE', '会话数据传输不完整，请重试。'));
    });
    try { port.postMessage(call); } catch { finish(noChat(bound)); }
  });
}

export function createOptionsHistory(): ConversationHistorySource {
  const archive = createFileHistory();
  const provided = new URLSearchParams(location.search).get('sourceTab');
  const source = provided !== null && /^\d+$/u.test(provided) && Number.isSafeInteger(Number(provided)) ? Number(provided) : undefined;
  let chat: number | undefined;
  async function account<T>(call: HistoryCall, signal: AbortSignal): Promise<Result<T>> {
    try {
      if (signal.aborted) return cancelled();
      chat ??= await findChat(source);
      if (signal.aborted) return cancelled();
      if (chat === undefined) return noChat(source !== undefined);
      const result = await request<T>(chat, call, signal, source !== undefined);
      if (!result.ok && result.error.code === 'UNAVAILABLE') chat = undefined;
      return result;
    } catch { return signal.aborted ? cancelled() : noChat(source !== undefined); }
  }
  return {
    list: signal => account<readonly ConversationMetadata[]>({ method: 'list' }, signal),
    listCatalog: signal => account<HistoryCatalog>({ method: 'catalog' }, signal),
    read: (conversationId, signal, source) => source === 'archive' || (source === undefined && archive.has(conversationId))
      ? archive.read(conversationId, signal) : account<HistoryTranscript>({ method: 'read', conversationId }, signal),
    listFiles: archive.list,
    loadFiles: archive.load,
  };
}
