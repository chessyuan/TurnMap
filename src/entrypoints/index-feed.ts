import type { ConversationIndex, Result, TurnMapSettings } from '../shared';
import { INDEX_PORT, SETTINGS_PORT, failure } from './protocol';
import { transientWorkerError, waitForReconnect } from './worker-connection';

type Update = Result<ConversationIndex | null>;

async function* connection<T>(name: string, key: string | null, signal: AbortSignal): AsyncGenerator<Result<T>> {
  const port = chrome.runtime.connect({ name });
  const queued: Result<T>[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  const close = () => { closed = true; wake?.(); };
  const disconnected = () => { void chrome.runtime.lastError; close(); };
  const receive = (update: Result<T>) => {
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
    port.postMessage(key);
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

async function* subscribe<T>(name: string, key: string | null, signal: AbortSignal): AsyncGenerator<Result<T>> {
  let failures = 0;
  while (!signal.aborted) {
    const started = Date.now();
    try {
      for await (const update of connection<T>(name, key, signal)) {
        if (!update.ok && transientWorkerError(update.error.code)) break;
        yield update;
        if (!update.ok) return;
      }
    } catch { /* The worker can restart while a port is being opened. */ }
    if (signal.aborted) break;
    if (Date.now() - started >= 5_000) failures = 0;
    if (!chrome.runtime?.id) {
      yield failure('UNAVAILABLE', 'The extension subscription disconnected.');
      return;
    }
    await waitForReconnect(failures++, signal);
  }
  yield failure('ABORTED', 'Subscription cancelled.');
}

export const watchSettings = (signal: AbortSignal) => subscribe<TurnMapSettings>(SETTINGS_PORT, null, signal);

export async function* watchIndex(id: string, signal: AbortSignal): AsyncGenerator<Update> {
  let last: ConversationIndex | null | undefined;
  for await (const update of subscribe<ConversationIndex | null>(INDEX_PORT, id, signal)) {
    if (!update.ok) { yield update; return; }
    const next = update.value;
    if (last && next && next.revision <= last.revision) {
      if (next.revision === last.revision && JSON.stringify(next) === JSON.stringify(last)) continue;
      yield { ok: true, value: null };
    } else if (last === null && next === null) continue;
    last = next;
    yield update;
  }
}
