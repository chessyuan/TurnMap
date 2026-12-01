import type { ConversationIndex, Result } from '../shared';
import { INDEX_PORT, failure } from './protocol';

type Update = Result<ConversationIndex | null>;

async function* connection(id: string, signal: AbortSignal): AsyncGenerator<Update> {
  const port = chrome.runtime.connect({ name: INDEX_PORT });
  const queued: Update[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  const close = () => { closed = true; wake?.(); };
  const disconnected = () => { void chrome.runtime.lastError; close(); };
  const receive = (update: Update) => {
    if (closed) return;
    const previous = queued.at(-1);
    if (previous?.ok && previous.value && update.ok && update.value) queued.pop();
    queued.push(update);
    wake?.();
  };
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(disconnected);
  signal.addEventListener('abort', close, { once: true });
  try {
    port.postMessage(id);
    while (!signal.aborted) {
      const next = queued.shift();
      if (next) { yield next; continue; }
      if (closed) break;
      await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
    }
  } finally {
    signal.removeEventListener('abort', close);
    port.onMessage.removeListener(receive);
    port.onDisconnect.removeListener(disconnected);
    port.disconnect();
  }
}

export async function* watchIndex(id: string, signal: AbortSignal): AsyncGenerator<Update> {
  let last: ConversationIndex | null | undefined;
  let failures = 0;
  while (!signal.aborted) {
    const started = Date.now();
    try {
      for await (const update of connection(id, signal)) {
        if (!update.ok) { yield update; return; }
        const next = update.value;
        if (last && next && next.revision <= last.revision) {
          if (next.revision === last.revision && JSON.stringify(next) === JSON.stringify(last)) continue;
          // A conversation can be deleted and recreated while the worker is asleep.
          yield { ok: true, value: null };
        } else if (last === null && next === null) continue;
        last = next;
        yield update;
      }
    } catch { /* Reconnect once to revive a suspended worker. */ }
    if (signal.aborted) break;
    if (Date.now() - started >= 5_000) failures = 0;
    if (++failures > 1) {
      yield failure('UNAVAILABLE', 'The index subscription disconnected.');
      return;
    }
    await new Promise<void>(resolve => setTimeout(resolve, 150));
  }
  yield failure('ABORTED', 'Subscription cancelled.');
}
