import type { ConversationSnapshot, MessageRepository, Result, SearchService } from '../shared';
import { watchIndex } from './index-feed';
import { CANCEL_REQUEST, DATA_REQUEST, OPEN_DATABASE, failure, type DatabaseReady, type Operations } from './protocol';
import { retryWorker } from './worker-connection';

export function openWorkerDatabase(signal?: AbortSignal): Promise<Result<DatabaseReady>> {
  return retryWorker<DatabaseReady>(async () => {
    const ready: Result<DatabaseReady> | undefined = await chrome.runtime.sendMessage(OPEN_DATABASE);
    return ready ?? failure('UNAVAILABLE', 'The extension worker did not open the database.');
  }, signal);
}

async function call<K extends keyof Operations>(
  method: K, input: Operations[K][0], signal?: AbortSignal,
): Promise<Result<Operations[K][1]>> {
  if (signal?.aborted) return failure('ABORTED', 'Request cancelled.');
  const id = crypto.randomUUID();
  const cancel = () => {
    void chrome.runtime.sendMessage({ channel: CANCEL_REQUEST, id }).catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const response: Result<Operations[K][1]> | undefined = await chrome.runtime.sendMessage({
      channel: DATA_REQUEST, id, call: { method, input },
    });
    if (response && typeof response.ok === 'boolean') return response;
  } catch { /* Mutations whose acknowledgement was lost must not be replayed blindly. */ }
  finally { signal?.removeEventListener('abort', cancel); }
  return failure('UNAVAILABLE', 'The worker did not confirm the request.');
}

/** Dispatch before pagehide returns. The worker owns completion after the document is gone. */
export function finishPageCapture(windows: readonly ConversationSnapshot[]) {
  void call('finishCapture', windows);
}

export function createDataClient(ready: DatabaseReady): MessageRepository & SearchService {
  return {
    watchIndex,
    applySnapshot: (snapshot, signal) => retryWorker(() => call('applySnapshot', snapshot, signal), signal),
    getIndex: (id, signal) => call('getIndex', id, signal),
    getMessage: (ref, signal) => call('getMessage', ref, signal),
    readMessages: (request, signal) => call('readMessages', request, signal),
    search: (query, signal) => call('search', query, signal),
    putBookmark: (target, note, signal) => call('putBookmark', { target, note }, signal),
    async removeBookmark(target, signal) {
      const result = await call('removeBookmark', target, signal);
      return result.ok ? { ok: true, value: undefined } : result;
    },
    ...(ready.bookmarkDetails && {
      putBookmarkDetails: (target, update, signal) => call('putBookmarkDetails', { target, update }, signal),
    }),
    ...(ready.renameTopic && {
      renameTopic: (conversationId, topicId, title, signal) => call('renameTopic', { conversationId, topicId, title }, signal),
    }),
    ...(ready.reorderTopics && {
      reorderTopics: (conversationId, topicIds, expectedRevision, signal) =>
        call('reorderTopics', { conversationId, topicIds, expectedRevision }, signal),
    }),
  };
}
