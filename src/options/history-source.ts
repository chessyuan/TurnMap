import type { ConversationHistorySource, ConversationMetadata, HistoryTranscript, Result } from '../shared';
import { failure, HISTORY_PORT, HISTORY_PROBE, type HistoryCall } from '../entrypoints/protocol';
import { createFileHistory } from './history-archive';

const cancelled = () => failure('ABORTED', '已取消读取历史。');
const noChat = () => failure('UNAVAILABLE', '请在同一浏览器窗口打开已登录的 ChatGPT，再刷新账号对话。也可以读取官方导出的会话 JSON。');

async function findChat(): Promise<number | undefined> {
  const current = await chrome.tabs.getCurrent();
  const probe = async (id: number) => {
    try { return await chrome.tabs.sendMessage(id, HISTORY_PROBE, { frameId: 0 }) === HISTORY_PORT; }
    catch { return false; }
  };
  // Keep a contextual export bound to its originating chat, including its workspace.
  if (current?.openerTabId !== undefined && await probe(current.openerTabId)) return current.openerTabId;
  const candidates = await chrome.tabs.query(current ? { windowId: current.windowId } : { currentWindow: true });
  candidates.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  for (const tab of candidates) {
    if (tab.id !== undefined && tab.id !== current?.id && !tab.discarded && await probe(tab.id)) return tab.id;
  }
  return undefined;
}

function request<T>(tabId: number, call: HistoryCall, signal: AbortSignal): Promise<Result<T>> {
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
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; finish(noChat()); });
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
    try { port.postMessage(call); } catch { finish(noChat()); }
  });
}

export function createOptionsHistory(): ConversationHistorySource {
  const archive = createFileHistory();
  let chat: number | undefined;
  async function account<T>(call: HistoryCall, signal: AbortSignal): Promise<Result<T>> {
    try {
      if (signal.aborted) return cancelled();
      chat ??= await findChat();
      if (signal.aborted) return cancelled();
      if (chat === undefined) return noChat();
      const result = await request<T>(chat, call, signal);
      if (!result.ok && result.error.code === 'UNAVAILABLE' && call.method === 'list') chat = undefined;
      return result;
    } catch { return signal.aborted ? cancelled() : noChat(); }
  }
  return {
    list: signal => account<readonly ConversationMetadata[]>({ method: 'list' }, signal),
    read: (conversationId, signal, source) => source === 'archive' || (source === undefined && archive.has(conversationId))
      ? archive.read(conversationId, signal) : account<HistoryTranscript>({ method: 'read', conversationId }, signal),
    listFiles: archive.list,
    loadFiles: archive.load,
  };
}
