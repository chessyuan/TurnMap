import type { Result } from '../../shared';
import { DATABASE_NAME } from '../../data/database';
import { titleKeys } from '../../shared/indexing/text';
import { emptyCounts, type ConversationRow } from './records';
import { DataError, failure, request, validId } from './transaction';

export const DATA_VERSION = 3;
export const stores = ['conversations', 'messages', 'bookmarks', 'headingBookmarks', 'topicGroups', 'promptTemplates',
  'indexMetadata', 'searchDocuments', 'tombstones', 'observations', 'conversationTemplates'];

function visit(store: IDBObjectStore, callback: (cursor: IDBCursorWithValue) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cursorRequest = store.openCursor();
    cursorRequest.onerror = () => reject(cursorRequest.error);
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) { resolve(); return; }
      try { callback(cursor); cursor.continue(); } catch (error) { reject(error); }
    };
  });
}

async function migrateV1(tx: IDBTransaction) {
  const ids = new Map<string, string[]>();
  await visit(tx.objectStore('messages'), (cursor) => {
    const row = cursor.value;
    if (!validId(row.conversationId) || !validId(row.messageId) || typeof row.text !== 'string' ||
      (row.role !== 'user' && row.role !== 'assistant')) throw new Error('Invalid legacy message');
    const order = ids.get(row.conversationId) ?? [];
    order.push(row.messageId);
    ids.set(row.conversationId, order);
    cursor.update({ ...row, observedAt: row.observedAt ?? 0, state: row.state ?? 'unknown', indexState: 'pending' });
  });
  const conversations = tx.objectStore('conversations');
  const adopt = (legacy: Partial<ConversationRow> & { conversationId: string; metadata?: Partial<ConversationRow>;
    orderedMessageIds?: string[]; items?: { messageId: string }[] }) => {
    const id = legacy.conversationId;
    const actual = ids.get(id) ?? [];
    const known = new Set(actual);
    const savedOrder = legacy.messageIds ?? legacy.orderedMessageIds ?? legacy.items?.map((item) => item.messageId) ?? [];
    const order = new Set(savedOrder.filter((key) => known.has(key)));
    for (const key of actual) order.add(key);
    const title = legacy.title ?? legacy.metadata?.title ?? null;
    const row: ConversationRow = { ...legacy, conversationId: id,
      url: legacy.url ?? legacy.metadata?.url ?? 'https://chatgpt.com/c/' + encodeURIComponent(id), title,
      revision: Math.max(1, legacy.revision ?? 1), historyStartReached: legacy.historyStartReached === true,
      titleObservedAt: title === null ? -1 : legacy.titleObservedAt ?? 0, urlObservedAt: legacy.urlObservedAt ?? 0,
      messageIds: [...order], epoch: crypto.randomUUID(),
      titleKeys: titleKeys(id, title) };
    conversations.put(row);
    tx.objectStore('indexMetadata').put({ ...emptyCounts(id), pending: actual.length });
    ids.delete(id);
  };
  await visit(conversations, (cursor) => adopt(cursor.value));
  for (const id of ids.keys()) adopt({ conversationId: id });
  await visit(tx.objectStore('promptTemplates'), (cursor) => {
    if (validId(cursor.value.conversationId)) {
      tx.objectStore('conversationTemplates').put(cursor.value);
      cursor.delete();
    }
  });
}

export async function openDatabase(factory?: Pick<IDBFactory, 'open'>): Promise<Result<IDBDatabase>> {
  try {
    const opening = (factory ?? indexedDB).open(DATABASE_NAME, DATA_VERSION);
    let blocked = false;
    const blockedResult = new Promise<never>((_, reject) => {
      opening.onblocked = () => {
        blocked = true;
        reject(new DataError('STORAGE_BLOCKED', 'Close the older TurnMap connection before upgrading.'));
      };
    });
    opening.onupgradeneeded = ({ oldVersion }) => {
      const db = opening.result, tx = opening.transaction!;
      if (blocked) { tx.abort(); return; }
      if (oldVersion === 0) {
        db.createObjectStore('conversations', { keyPath: 'conversationId' });
        db.createObjectStore('messages', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('bookmarks', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('topicGroups', { keyPath: ['conversationId', 'id'] });
        db.createObjectStore('promptTemplates', { keyPath: 'id' });
      }
      if (oldVersion < 2) {
        tx.objectStore('messages').createIndex('byState', ['conversationId', 'indexState']);
        tx.objectStore('conversations').createIndex('byTitle', 'titleKeys', { multiEntry: true });
        db.createObjectStore('indexMetadata', { keyPath: 'conversationId' });
        db.createObjectStore('tombstones', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('observations', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('conversationTemplates', { keyPath: ['conversationId', 'id'] });
        const documents = db.createObjectStore('searchDocuments', { keyPath: ['conversationId', 'messageId'] });
        documents.createIndex('byTerm', 'keys', { multiEntry: true });
        documents.createIndex('byRole', ['conversationId', 'role']);
      }
      if (oldVersion < 3) {
        db.createObjectStore('headingBookmarks', { keyPath: ['conversationId', 'messageId', 'headingId'] });
      }
      if (oldVersion === 1) void migrateV1(tx).catch(() => { try { tx.abort(); } catch { /* already rolled back */ } });
    };
    const connection = request(opening).then((db) => {
      if (blocked) db.close();
      db.onversionchange = () => db.close();
      return db;
    });
    return { ok: true, value: await Promise.race([connection, blockedResult]) };
  } catch (error) {
    return { ok: false, error: failure(error) };
  }
}
