import type { Result } from '../shared';

export const DATABASE_NAME = 'turnmap';
export const DATABASE_VERSION = 1;

/** Open in the extension service worker. The caller owns the connection. */
export function openDatabase(): Promise<Result<IDBDatabase>> {
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch {
      resolve({ ok: false, error: { code: 'STORAGE_FAILED', message: 'IndexedDB is unavailable.' } });
      return;
    }

    let blocked = false;
    request.onupgradeneeded = (event) => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }
      if (event.oldVersion === 0) {
        const db = request.result;
        db.createObjectStore('conversations', { keyPath: 'conversationId' });
        db.createObjectStore('messages', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('bookmarks', { keyPath: ['conversationId', 'messageId'] });
        db.createObjectStore('topicGroups', { keyPath: ['conversationId', 'id'] });
        db.createObjectStore('promptTemplates', { keyPath: 'id' });
      }
    };
    request.onblocked = () => {
      blocked = true;
      resolve({ ok: false, error: { code: 'STORAGE_BLOCKED', message: 'Another connection is holding the database open.' } });
    };
    request.onerror = () => {
      const code = request.error?.name === 'QuotaExceededError' ? 'QUOTA_EXCEEDED' : 'STORAGE_FAILED';
      resolve({ ok: false, error: { code, message: 'Could not open the TurnMap database.' } });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve({ ok: true, value: db });
    };
  });
}
