import { createAccountHistory } from '../content/adapters/chatgpt/account-history';
import { failure, HISTORY_PORT, HISTORY_PROBE, type HistoryCall } from './protocol';

function fromOptions(sender?: chrome.runtime.MessageSender) {
  return sender?.id === chrome.runtime.id &&
    sender.url?.split(/[?#]/u)[0] === chrome.runtime.getURL('options.html');
}

export function registerHistoryPort() {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message === HISTORY_PROBE && fromOptions(sender)) respond(HISTORY_PORT);
  });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== HISTORY_PORT) return;
    if (!fromOptions(port.sender)) { port.disconnect(); return; }
    const life = new AbortController();
    port.onDisconnect.addListener(() => life.abort());
    const run = async (call: HistoryCall) => {
      port.onMessage.removeListener(run);
      const source = createAccountHistory();
      try {
        const result = call?.method === 'catalog' && source.listCatalog ? await source.listCatalog(life.signal) :
          call?.method === 'list' ? await source.list(life.signal) :
          call?.method === 'read' && typeof call.conversationId === 'string' ? await source.read(call.conversationId, life.signal) :
            failure('INVALID_INPUT', '无法识别此历史请求。');
        if (life.signal.aborted) return;
        // Only the public transcript or catalog crosses into the extension page.
        // Small chunks keep long conversations below Chrome's port-message size limit.
        const json = JSON.stringify(result);
        const chunkSize = 256 * 1024;
        for (let start = 0; start < json.length; start += chunkSize) port.postMessage({ text: json.slice(start, start + chunkSize) });
        port.postMessage({ done: true });
      } catch {
        if (!life.signal.aborted) port.disconnect();
      }
    };
    port.onMessage.addListener(run);
  });
}
