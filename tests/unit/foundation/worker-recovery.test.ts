import { afterEach, expect, it, vi } from 'vitest';
import { createDataClient, openWorkerDatabase } from '../../../src/entrypoints/data-client';
import { watchIndex } from '../../../src/entrypoints/index-feed';
import type { ConversationSnapshot } from '../../../src/shared';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const metadata = { conversationId: 'chat', title: null, url: 'https://chatgpt.com/c/chat' };
const snapshot: ConversationSnapshot = { metadata, observedAt: 51, historyStartReached: true, placement: { kind: 'overlap' },
  messages: [{ conversationId: 'chat', messageId: 'new', role: 'user', text: 'A posted message', state: 'final' }] };
const summary = { conversationId: 'chat', revision: 1, messageCount: 1, historyStartReached: true };

it('finishes startup after the worker wakes, and cancels a blocked startup without another request', async () => {
  vi.useFakeTimers();
  const ready = { version: 4, bookmarkDetails: true, renameTopic: true, reorderTopics: true };
  const blocked = { ok: false, error: { code: 'STORAGE_BLOCKED', message: 'Opening' } };
  const sendMessage = vi.fn().mockRejectedValueOnce(new Error('Worker starting')).mockResolvedValueOnce(blocked)
    .mockResolvedValueOnce({ ok: true, value: ready }).mockResolvedValue(blocked);
  vi.stubGlobal('chrome', { runtime: { id: 'turnmap', sendMessage } });
  const start = openWorkerDatabase();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await start).toEqual({ ok: true, value: ready });
  const life = new AbortController();
  const pending = openWorkerDatabase(life.signal);
  await vi.advanceTimersByTimeAsync(1);
  life.abort();
  expect(await pending).toMatchObject({ ok: false, error: { code: 'ABORTED' } });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sendMessage).toHaveBeenCalledTimes(4);
});

it('replays the same idempotent DOM snapshot after a lost worker reply, without replaying bookmark writes', async () => {
  vi.useFakeTimers();
  const sendMessage = vi.fn().mockRejectedValueOnce(new Error('Worker went to sleep')).mockResolvedValueOnce({ ok: true, value: summary });
  vi.stubGlobal('chrome', { runtime: { id: 'turnmap', sendMessage } });
  const data = createDataClient({ version: 4, bookmarkDetails: true, renameTopic: true, reorderTopics: true });
  const result = data.applySnapshot(snapshot, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await result).toEqual({ ok: true, value: summary });
  expect(sendMessage.mock.calls.map(([call]) => call.call.input)).toEqual([snapshot, snapshot]);
  sendMessage.mockClear().mockRejectedValue(new Error('Acknowledgement lost'));
  expect((await data.putBookmark({ conversationId: 'chat', messageId: 'new' }, 'note')).ok).toBe(false);
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it('resumes a live index after two consecutive failed connections and stops reconnecting on abort', async () => {
  vi.useFakeTimers();
  const current = { ...summary, metadata, items: [] };
  let attempts = 0;
  function event<T>() {
    const handlers = new Set<(value: T) => void>();
    return { addListener: (fn: (value: T) => void) => handlers.add(fn),
      removeListener: (fn: (value: T) => void) => handlers.delete(fn), emit: (value: T) => handlers.forEach(fn => fn(value)) };
  }
  const connect = () => {
    const onDisconnect = event<void>(), onMessage = event<unknown>();
    return { onDisconnect, onMessage, disconnect() {}, postMessage() {
      if (++attempts < 3) onDisconnect.emit(); else onMessage.emit({ ok: true, value: current });
    } };
  };
  vi.stubGlobal('chrome', { runtime: { id: 'turnmap', connect } });
  const life = new AbortController();
  const stream = watchIndex('chat', life.signal);
  const first = stream.next();
  try {
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await first).value).toEqual({ ok: true, value: current });
  } finally { life.abort(); await stream.return(undefined); }
  await vi.advanceTimersByTimeAsync(30_000);
  expect(attempts).toBe(3);
});
