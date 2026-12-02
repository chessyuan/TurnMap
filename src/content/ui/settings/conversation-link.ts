import type { ConversationHistorySource, ConversationMetadata, HistoryTranscript, Result } from '../../../shared';
import { action, element, field, notice, report } from './controls';

const cancelled = (): Result<never> => ({ ok: false, error: { code: 'ABORTED', message: '已取消读取对话。' } });
interface VerifiedLink { metadata: ConversationMetadata; snapshot?: HistoryTranscript }

function belongsTo(transcript: HistoryTranscript, id: string) {
  return transcript.source === 'account' && transcript.metadata.conversationId === id &&
    transcript.messages.every(message => message.conversationId === id);
}

function hasFinishedAnswer(transcript: HistoryTranscript) {
  return transcript.messages.some(m => m.role === 'assistant') && !transcript.messages.some(m => m.state === 'streaming');
}

function conversationId(value: string): string | undefined {
  const text = value.trim();
  if (!text || /[\\\s]/u.test(text)) return;
  try {
    const address = text.startsWith('/') && !text.startsWith('//') ? 'https://chatgpt.com' + text :
      /^chatgpt\.com\//iu.test(text) ? 'https://' + text : text;
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.origin !== 'https://chatgpt.com' || url.username || url.password) return;
    const match = /^\/(?:g\/([^/]+)\/)?c\/([A-Za-z0-9_-]+)\/?$/u.exec(url.pathname);
    if (match?.[1] && /[/\\?#\s]/u.test(decodeURIComponent(match[1]))) return;
    return match?.[2];
  } catch { return; }
}

/** Explicitly verified snapshots live only in this picker and only until the next account refresh. */
export function createConversationLink(doc: Document, source: ConversationHistorySource | undefined, signal: AbortSignal,
  choose: (id: string) => void) {
  const root = element(doc, 'details', 'source-tools');
  root.hidden = !source;
  const input = element(doc, 'input');
  input.type = 'text'; input.inputMode = 'url'; input.autocomplete = 'off'; input.spellcheck = false;
  input.placeholder = 'https://chatgpt.com/c/…';
  const check = action(doc, '验证并选择对话');
  const status = notice(doc);
  root.append(element(doc, 'summary', '', '通过 ChatGPT 对话链接选择'), field(doc, 'ChatGPT 对话链接', input), check, status);
  const verified = new Map<string, VerifiedLink>();
  let verification: AbortController | undefined;
  let epoch = new AbortController();
  let locked = false;

  function controls() {
    input.disabled = locked;
    check.disabled = locked || !!verification || !input.value.trim();
  }
  function cancelCheck() {
    verification?.abort(); verification = undefined;
    report(status, ''); controls();
  }
  function reset() {
    epoch.abort(); epoch = new AbortController();
    verified.clear();
    cancelCheck();
  }
  async function read(id: string, caller: AbortSignal, origin?: HistoryTranscript['source']): Promise<Result<HistoryTranscript>> {
    if (signal.aborted || caller.aborted) return cancelled();
    if (!source) return { ok: false, error: { code: 'UNAVAILABLE', message: '完整对话来源不可用。' } };
    if (origin !== 'account') return source.read(id, caller, origin);
    const entry = verified.get(id);
    if (entry?.snapshot) {
      const snapshot = entry.snapshot;
      // Share the validation read with the first export; a later retry can pick up a newly finished answer.
      if (!hasFinishedAnswer(snapshot)) delete entry.snapshot;
      return { ok: true, value: snapshot };
    }
    const scope = AbortSignal.any([caller, signal, epoch.signal]);
    const result = await source.read(id, scope, 'account');
    if (scope.aborted) return cancelled();
    if (entry && result.ok && belongsTo(result.value, id) && hasFinishedAnswer(result.value)) entry.snapshot = result.value;
    return result;
  }
  async function verify() {
    if (!source || locked || verification || signal.aborted) return;
    const id = conversationId(input.value);
    if (!id) { report(status, '请粘贴 chatgpt.com 上包含 /c/ 的对话链接。', true); return; }
    const request = verification = new AbortController();
    controls();
    report(status, '正在核对链接中的对话…');
    try {
      const result = await read(id, request.signal, 'account');
      if (request.signal.aborted) return;
      if (!result.ok) { report(status, '对话链接验证失败。' + result.error.message, true); return; }
      const transcript = result.value;
      if (!belongsTo(transcript, id)) {
        report(status, '返回的数据与链接中的对话不一致。', true); return;
      }
      verified.set(id, { metadata: transcript.metadata, snapshot: transcript });
      report(status, '已选择“' + (transcript.metadata.title || id) + '”。');
      choose(id);
    } catch {
      if (!request.signal.aborted) report(status, '对话链接验证失败，请检查当前 ChatGPT 工作区后重试。', true);
    } finally {
      if (verification === request) { verification = undefined; controls(); }
    }
  }
  check.onclick = () => { void verify(); };
  input.addEventListener('input', cancelCheck);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); void verify(); }
  });
  signal.addEventListener('abort', reset, { once: true });
  controls();
  return { root, verified: verified as ReadonlyMap<string, VerifiedLink>, read, reset,
    setLocked(value: boolean) { locked = value; if (value && verification) cancelCheck(); else controls(); } };
}
