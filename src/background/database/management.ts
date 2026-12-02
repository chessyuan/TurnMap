import type { ConversationMetadata, Result, StorageUsage } from '../../shared';
import { bookmarkStores } from './bookmarks';
import { Connection, conversation, touch } from './connection';
import { allIndexesClearedAt, emptyCounts, type ConversationRow } from './records';
import { aborted, failure, get, request, scoped, validId, visit } from './transaction';

const indexStores = ['messages', 'searchDocuments', 'observations', 'tombstones'];

async function originUsage() {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate();
    const bytes = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
    return { usageBytes: bytes(estimate?.usage), quotaBytes: bytes(estimate?.quota) };
  } catch {
    return { usageBytes: null, quotaBytes: null };
  }
}

export function dataManagement(io: Connection) {
  return {
    listConversations: (signal?: AbortSignal) => io.read(['conversations'], signal, async tx => {
      const metadata: ConversationMetadata[] = [];
      await visit(tx.objectStore('conversations').openCursor(), cursor => {
        const { conversationId, title, url }: ConversationRow = cursor.value;
        metadata.push({ conversationId, title, url });
      });
      return metadata;
    }),
    async getDataUsage(signal?: AbortSignal): Promise<Result<StorageUsage>> {
      const stores = ['conversations', 'messages', 'bookmarks', 'headingBookmarks', 'promptTemplates'];
      const counts = await io.read(stores, signal, async tx => {
        const count = (store: string) => request(tx.objectStore(store).count());
        const [conversationCount, messageCount, messages, headings, promptCount] =
          await Promise.all([count('conversations'), count('messages'), count('bookmarks'), count('headingBookmarks'), count('promptTemplates')]);
        return { conversationCount, messageCount, bookmarkCount: messages + headings, promptCount };
      });
      if (!counts.ok) return counts;
      const estimate = await originUsage();
      if (signal?.aborted) return { ok: false, error: failure(aborted()) };
      return { ok: true, value: { ...counts.value, ...estimate } };
    },
    clearIndexes: (id: string | null, signal?: AbortSignal) =>
      io.commit(['conversations', 'indexMetadata', 'profileSettings', ...indexStores], signal, async (tx, changed) => {
        const conversations = tx.objectStore('conversations');
        const counts = tx.objectStore('indexMetadata');
        const selected = id === null ? null : await conversation(tx, id);
        const now = Date.now();
        if (id === null) {
          const old = await get<number>(tx, 'profileSettings', allIndexesClearedAt);
          tx.objectStore('profileSettings').put(Math.max(now, old ?? 0), allIndexesClearedAt);
          counts.clear();
        }
        for (const name of indexStores) {
          const store = tx.objectStore(name);
          if (id === null) store.clear();
          else store.delete(scoped(id));
        }
        const reset = (row: ConversationRow) => {
          const alreadyEmpty = row.clearedAt !== undefined && !row.titleKeys.length && row.messageIds.length === 0 &&
            !row.historyStartReached && !row.authoritative && !row.branch;
          row.clearedAt = Math.max(row.clearedAt ?? 0, now, row.urlObservedAt, row.titleObservedAt, row.branch?.switchedAt ?? 0);
          counts.put(emptyCounts(row.conversationId));
          if (alreadyEmpty) {
            conversations.put(row);
            return;
          }
          row.messageIds = [];
          row.titleKeys = [];
          row.historyStartReached = false;
          row.epoch = crypto.randomUUID();
          delete row.authoritative;
          delete row.branch;
          touch(tx, row);
          changed.add(row.conversationId);
        };
        if (selected) reset(selected);
        else await visit(conversations.openCursor(), cursor => reset(cursor.value));
      }),
    clearBookmarks: (signal?: AbortSignal) =>
      io.commit(['conversations', ...bookmarkStores], signal, async (tx, changed) => {
        for (const name of bookmarkStores) {
          const store = tx.objectStore(name);
          await visit(store.openKeyCursor(), cursor => {
            const key = cursor.primaryKey;
            if (Array.isArray(key) && validId(key[0])) changed.add(key[0]);
          });
          store.clear();
        }
        for (const id of changed) {
          if (id === null) continue;
          const row = await get<ConversationRow>(tx, 'conversations', id);
          if (row) touch(tx, row);
        }
      }),
  };
}
