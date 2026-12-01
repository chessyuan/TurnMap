import { createDataService, openDatabase } from '../../src/background/database';
import type { Result } from '../../src/shared';

function unwrap<T>(r: Result<T>) {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

export async function runNativeChecks() {
  const name = 'turnmap-data-qa-' + crypto.randomUUID();
  const factory = { open: (_: string, version?: number) => indexedDB.open(name, version) };
  const id = 'fixture', count = 1000;
  let connection: IDBDatabase | undefined;
  let data: ReturnType<typeof createDataService> | undefined;
  try {
    const upgrading = indexedDB.open(name, 1);
    upgrading.onupgradeneeded = () => {
      const db = upgrading.result;
      db.createObjectStore('conversations', { keyPath: 'conversationId' });
      db.createObjectStore('messages', { keyPath: ['conversationId', 'messageId'] });
      db.createObjectStore('bookmarks', { keyPath: ['conversationId', 'messageId'] });
      db.createObjectStore('topicGroups', { keyPath: ['conversationId', 'id'] });
      db.createObjectStore('promptTemplates', { keyPath: 'id' });
    };
    connection = await new Promise<IDBDatabase>((resolve, reject) => {
      upgrading.onsuccess = () => resolve(upgrading.result);
      upgrading.onerror = () => reject(upgrading.error);
    });
    const tx = connection.transaction(['conversations', 'messages'], 'readwrite');
    const order = Array.from({ length: count }, (_, i) => String(i));
    tx.objectStore('conversations').put({ conversationId: id, messageIds: order, title: 'Native title' });
    for (const [n, key] of order.entries()) tx.objectStore('messages').put({ conversationId: id, messageId: key,
      text: n === 983 ? '# native Ｚebra example' : 'normal message ' + n, role: n % 2 ? 'assistant' : 'user', state: 'final' });
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    connection.close();
    data = createDataService(unwrap(await openDatabase(factory)));
    const query = { conversationId: id, text: 'zebra native', limit: 5 };
    const before = unwrap(await data.searchFullText(query)).searchedMessageCount;
    const partial = unwrap(await data.runIndexBatch(id, 64)).indexedCount;
    data.close();
    data = createDataService(unwrap(await openDatabase(factory)));
    unwrap(await data.recoverIndexes());
    const started = performance.now();
    const hits = unwrap(await data.searchFullText(query, { field: 'heading' }));
    const elapsedMs = performance.now() - started;
    const hit = hits.hits[0]!;
    return { extension: chrome.runtime.getManifest().name, protocol: location.protocol, before, partial,
      loaded: hits.coverage.loadedCount, indexed: hits.searchedMessageCount, candidates: hits.candidateCount,
      number: hit.messageNumber, ranges: hit.ranges.map((r) => hit.excerpt.slice(r.start, r.end)), elapsedMs };
  } finally {
    data?.close();
    connection?.close();
    const remove = indexedDB.deleteDatabase(name);
    await new Promise<void>((resolve, reject) => { remove.onsuccess = () => resolve(); remove.onerror = () => reject(remove.error); });
  }
}
