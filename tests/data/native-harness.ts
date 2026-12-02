import { createDataService, openDatabase } from '../../src/background/database';
import type { ConversationMessage, ConversationSnapshot, Result } from '../../src/shared';
import { seedLegacyV2 } from './legacy-v2';
import { seedLegacyV3 } from './legacy-v3';

function unwrap<T>(r: Result<T>) {
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

async function deleteFixture(name: string) {
  const remove = indexedDB.deleteDatabase(name);
  await new Promise<void>((resolve, reject) => { remove.onsuccess = () => resolve(); remove.onerror = () => reject(remove.error); });
}

export async function runNativeBranchChecks() {
  const name = 'turnmap-branch-qa-' + crypto.randomUUID();
  const open = async () => createDataService(unwrap(await openDatabase({ open: (_, version) => indexedDB.open(name, version) })));
  const id = 'branch', life = new AbortController();
  const sample = (ids: string[], observedAt: number, branchSwitch?: ConversationSnapshot['branchSwitch']): ConversationSnapshot => ({
    metadata: { conversationId: id, title: 'Edit', url: 'https://chatgpt.com/c/branch' }, observedAt,
    messages: ids.map(messageId => ({ conversationId: id, messageId, text: messageId, state: 'final', role: 'user' })),
    placement: { kind: 'overlap' }, historyStartReached: true, ...(branchSwitch && { branchSwitch }),
  });
  let writer = await open();
  const reader = await open(), changes = reader.watchIndex(id, life.signal);
  try {
    unwrap(await writer.ingestAndIndex(sample(['first', 'original', 'original-tail'], 1)));
    unwrap(await writer.putBookmark({ conversationId: id, messageId: 'original-tail' }, 'Keep this'));
    await changes.next();
    const pending = changes.next();
    unwrap(await writer.applySnapshot(sample(['edited'], 2, { previousMessageId: 'original', nextMessageId: 'edited' })));
    const notification = (await pending).value;
    unwrap(await writer.resumeIndex(id));
    const whileAway = unwrap(await reader.search({ conversationId: id, text: 'original', limit: 5 }));
    writer.close();
    writer = await open();
    unwrap(await writer.applySnapshot(sample(['original'], 3, { previousMessageId: 'edited', nextMessageId: 'original' })));
    const report = { notification, whileAway, restored: unwrap(await reader.getIndex(id)),
      search: unwrap(await reader.search({ conversationId: id, text: 'original', limit: 5 })),
      coverage: unwrap(await reader.getCoverage(id)) };
    unwrap(await writer.deleteConversation(id));
    unwrap(await writer.ingestAndIndex(sample(['first', 'old', 'new-answer', 'old-tail', 'new-tail'], 4)));
    unwrap(await writer.putBookmark({ conversationId: id, messageId: 'old-tail' }, 'Hidden, kept'));
    unwrap(await writer.applySnapshot(sample(['new-answer'], 5, { previousMessageId: 'old', nextMessageId: 'new-answer',
      verifiedPath: ['first', 'uncaptured-question', 'new-answer', 'new-tail'] })));
    const repaired = unwrap(await reader.getIndex(id)), repairedCoverage = unwrap(await reader.getCoverage(id));
    writer.close();
    writer = await open();
    unwrap(await writer.applySnapshot(sample(['old'], 6, { previousMessageId: 'uncaptured-question', nextMessageId: 'old' })));
    return { ...report, repaired, repairedCoverage, sparseReturn: unwrap(await reader.getIndex(id)) };
  } finally {
    life.abort();
    await changes.return(undefined);
    writer.close();
    reader.close();
    await deleteFixture(name);
  }
}

export async function runNativeFeatureChecks() {
  const name = 'turnmap-feature-qa-' + crypto.randomUUID();
  const open = async () => createDataService(unwrap(await openDatabase({ open: (_, version) => indexedDB.open(name, version) })));
  const ctrl = new AbortController();
  let writer: Awaited<ReturnType<typeof open>> | undefined;
  let reader: typeof writer;
  try {
    await seedLegacyV3(indexedDB, name);
    writer = await open();
    reader = await open();
    const before = unwrap(await reader.getIndex('legacy'));
    const settings = reader.watchSettings(ctrl.signal);
    let published;
    try {
      await settings.next();
      const waiting = settings.next();
      unwrap(await writer.updateSettings({ theme: 'dark', side: 'left' }));
      published = (await waiting).value;
    } finally { await settings.return(undefined); }
    const old = unwrap(await reader.listProfileTemplates())[0]!;
    unwrap(await writer.saveProfileTemplate({ ...old, category: '工作', body: '新的正文', expectedUpdatedAt: old.updatedAt }));
    unwrap(await writer.clearIndexes('legacy'));
    const usage = unwrap(await reader.getDataUsage());
    writer.close();
    reader.close();
    reader = await open();
    const index = unwrap(await reader.getIndex('legacy'));
    const reopenedSettings = unwrap(await reader.getSettings());
    const prompts = unwrap(await reader.listProfileTemplates());
    const scopedPrompts = unwrap(await reader.listTemplates('legacy'));
    unwrap(await reader.clearBookmarks());
    return { before, published, usage, index, reopenedSettings, prompts, scopedPrompts,
      after: unwrap(await reader.getDataUsage()) };
  } finally {
    ctrl.abort();
    writer?.close();
    reader?.close();
    await deleteFixture(name);
  }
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
    await deleteFixture(name);
  }
}

export async function runNativePanelChecks() {
  const name = 'turnmap-panel-storage-qa-' + crypto.randomUUID();
  const open = async () => createDataService(unwrap(await openDatabase({ open: (_, v) => indexedDB.open(name, v) })));
  const id = 'legacy', other = 'other';
  const target = { conversationId: id, messageId: 'reply' };
  const first = { ...target, headingId: 'h-1' }, second = { ...target, headingId: 'h-2' };
  const observed = (conversationId: string): ConversationSnapshot => {
    const msg: ConversationMessage = { conversationId, messageId: target.messageId, role: 'assistant', text: 'old', state: 'final',
      headings: [{ id: first.headingId, level: 2, text: '小结' }, { id: second.headingId, level: 2, text: '小结' }] };
    return { metadata: { conversationId, url: 'https://chatgpt.com/c/' + conversationId, title: null }, messages: [msg],
      observedAt: 2, historyStartReached: true, placement: { kind: 'overlap' } };
  };
  const control = new AbortController();
  let data: Awaited<ReturnType<typeof open>> | undefined;
  let observer: typeof data;
  try {
    await seedLegacyV2(indexedDB, name);
    data = await open();
    observer = await open();
    const migrated = unwrap(await data.getIndex(id));
    const search = unwrap(await data.search({ conversationId: id, text: 'old', limit: 2 }));
    unwrap(await data.applySnapshot(observed(id)));
    unwrap(await data.applySnapshot(observed(other)));
    unwrap(await data.putBookmarkDetails({ ...first, conversationId: other }, { note: 'other conversation', tags: ['other'] }));
    unwrap(await data.createTopic(other, 'z', 'Other Z'));
    const otherBefore = unwrap(await data.getIndex(other));

    unwrap(await data.putBookmark(target, 'whole message'));
    unwrap(await data.putBookmarkDetails(first, { note: 'first heading' }));
    unwrap(await data.putBookmarkDetails(second, { tags: ['second'] }));
    const edits = await Promise.all([
      data.putBookmarkDetails(first, { tags: [' z ', '', 'a', 'z'] }),
      observer.putBookmarkDetails(first, { note: 'first edited' }),
      data.putBookmarkDetails(second, { note: 'second edited' }),
    ]);
    edits.forEach(unwrap);
    const beforeDelete = unwrap(await data.getIndex(id));
    const updates = observer.watchIndex(id, control.signal);
    await updates.next();
    const pending = updates.next();
    const renamed = unwrap(await data.renameTopic(id, 'z', ' Last group '));
    const published = (await pending).value;
    await updates.return(undefined);
    const secondRename = unwrap(await data.renameTopic(id, 'a', 'First group'));
    const reordered = unwrap(await data.reorderTopics(id, ['z', 'a'], secondRename.revision));
    const stale = await data.reorderTopics(id, ['a', 'z'], secondRename.revision);
    unwrap(await data.removeBookmark(first));
    const afterDelete = unwrap(await data.getIndex(id));
    data.close();
    observer.close();
    data = await open();
    const reopened = unwrap(await data.getIndex(id));
    const otherReopened = unwrap(await data.getIndex(other));
    return { migrated, search, beforeDelete, renamed, published, secondRename, reordered, stale, afterDelete,
      reopened, otherBefore, otherReopened };
  } finally {
    control.abort();
    observer?.close();
    data?.close();
    await deleteFixture(name);
  }
}
