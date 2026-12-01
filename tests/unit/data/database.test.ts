import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { DATABASE_VERSION, openDatabase } from '../../../src/data/database';

afterEach(() => vi.unstubAllGlobals());

it('can reopen the v1 schema without replacing stored records', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const first = await openDatabase();
  if (!first.ok) throw new Error(first.error.code);
  const tx = first.value.transaction('conversations', 'readwrite');
  tx.objectStore('conversations').put({ conversationId: 'fixture-conversation' });
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
  first.value.close();

  const reopened = await openDatabase();
  if (!reopened.ok) throw new Error(reopened.error.code);
  try {
    expect(reopened.value.version).toBe(DATABASE_VERSION);
    const request = reopened.value.transaction('conversations').objectStore('conversations').count();
    const count = await new Promise<number>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(count).toBe(1);
  } finally {
    reopened.value.close();
  }
});

it('returns a typed storage error when opening IndexedDB is denied', async () => {
  vi.stubGlobal('indexedDB', { open() { throw new DOMException('denied', 'SecurityError'); } });
  expect(await openDatabase()).toMatchObject({ ok: false, error: { code: 'STORAGE_FAILED' } });
});
