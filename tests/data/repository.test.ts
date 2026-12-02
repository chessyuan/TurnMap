import { IDBFactory, IDBObjectStore as FakeStore } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase as legacyOpen } from '../../src/data/database';
import { DATA_VERSION, openDataService, openDatabase } from '../../src/background/database';
import { buildDocument } from '../../src/shared/indexing/document';
import { message, setup, snapshot, value } from './helpers';

describe('durable ingestion', () => {
  it('issues zero store writes when replaying an identical snapshot and bookmark', async () => {
    const { service } = await setup();
    const m = message('D', 'one', 'body');
    const input = snapshot('D', [m]);
    value(await service.ingestAndIndex(input));
    value(await service.putBookmark(m, 'memo'));
    const spies = [vi.spyOn(FakeStore.prototype, 'put'), vi.spyOn(FakeStore.prototype, 'add'), vi.spyOn(FakeStore.prototype, 'delete')];
    try {
      value(await service.ingestAndIndex(input));
      value(await service.putBookmark(m, 'memo'));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally { for (const spy of spies) spy.mockRestore(); }
  });
  it('deduplicates exact snapshots, merges anchored windows, rejects ambiguous ordering atomically', async () => {
    const { service } = await setup();
    const m = (n: number) => message('A', String(n), 'message ' + n);
    const first = snapshot('A', [m(2), m(3)]);
    const saved = value(await service.applySnapshot(first));
    expect(value(await service.applySnapshot(first))).toEqual(saved);
    value(await service.applySnapshot(snapshot('A', [m(1)], 2, { placement: { kind: 'before', anchorId: '2' } })));
    value(await service.applySnapshot(snapshot('A', [m(3), m(4)], 3)));
    const before = value(await service.getIndex('A'));
    expect(before?.items.map((i) => i.messageId)).toEqual(['1', '2', '3', '4']);
    expect(await service.applySnapshot(snapshot('A', [m(4), m(9), m(1)], 4))).toMatchObject({ ok: false, error: { code: 'ORDER_CONFLICT' } });
    expect(value(await service.getIndex('A'))).toEqual(before);
    expect(value(await service.getMessage(m(9)))).toBeNull();
    expect(await service.applySnapshot(snapshot('A', [m(2), m(2)]))).toMatchObject({ error: { code: 'INVALID_INPUT' } });
    const page = value(await service.readMessages({ conversationId: 'A', limit: 2 }));
    expect(page.messages.map((item) => item.messageId)).toEqual(['1', '2']);
    expect(value(await service.readMessages({ conversationId: 'A', limit: 2, cursor: page.nextCursor! })).messages[0]?.messageId).toBe('3');
    value(await service.putBookmark(m(2), 'note'));
    expect(await service.readMessages({ conversationId: 'A', limit: 2, cursor: page.nextCursor! })).toMatchObject({ error: { code: 'STALE_CURSOR' } });
  });

  it('invalidates changed postings at commit, protects observation watermarks and never infers deletion from virtualization', async () => {
    const { service } = await setup();
    const old = message('A', 'x', 'first'), other = message('A', 'y', 'other');
    value(await service.ingestAndIndex(snapshot('A', [old, other])));
    value(await service.applySnapshot(snapshot('A', [old], 10)));
    value(await service.applySnapshot(snapshot('A', [{ ...old, text: 'obsolete' }], 5)));
    expect(value(await service.getMessage(old))?.text).toBe('first');
    expect(value(await service.getMessage(other))?.text).toBe('other');
    value(await service.applySnapshot(snapshot('A', [{ ...old, text: 'changed' }], 11)));
    expect(value(await service.searchFullText({ conversationId: 'A', text: 'first', limit: 15 }))).toMatchObject({
      hits: [], searchedMessageCount: 1, coverage: { loadedCount: 2, indexedCount: 1, pendingCount: 1, history: 'unloaded' },
    });
    expect(value(await service.getMessageIndexState(old))).toBe('loaded');
    value(await service.resumeIndex('A'));
    expect(value(await service.search({ conversationId: 'A', text: 'changed', limit: 4 })).hits[0]?.messageId).toBe('x');
  });

  it('tracks metadata freshness and distinguishes indexed windows from history acknowledged at the start', async () => {
    const { service } = await setup();
    const m = message('A', 'x', 'data');
    const input = snapshot('A', [m], 4);
    expect(value(await service.ingestAndIndex(input))).toMatchObject({ indexState: 'indexed', history: 'unloaded', isComplete: false });
    const metadata = { ...input.metadata, title: 'Renamed', url: 'https://chatgpt.com/g/project/c/A' };
    value(await service.applySnapshot({ ...input, observedAt: 9, metadata, historyStartReached: true }));
    value(await service.applySnapshot({ ...input, observedAt: 7 }));
    expect(value(await service.getIndex('A'))?.metadata).toEqual(metadata);
    expect(value(await service.getCoverage('A'))).toMatchObject({ indexState: 'indexed', history: 'start-reached', isComplete: true });
  });

  it('migrates populated v1 preserving order, collections and profile templates, and resumes the pending queue at startup', async () => {
    const factory = new IDBFactory();
    vi.stubGlobal('indexedDB', factory);
    const legacy = value(await legacyOpen());
    const tx = legacy.transaction(Array.from(legacy.objectStoreNames), 'readwrite');
    const id = 'legacy', t = { id: 'p', title: 'old', body: 'body', createdAt: 1, updatedAt: 2 };
    tx.objectStore('conversations').put({ conversationId: id, title: 'Order', messageIds: ['z', 'a'], revision: 5, historyStartReached: true });
    for (const key of ['a', 'z']) tx.objectStore('messages').put(message(id, key, 'legacy text'));
    tx.objectStore('bookmarks').put({ conversationId: id, messageId: 'z', note: 'kept', createdAt: 1, updatedAt: 2 });
    tx.objectStore('topicGroups').put({ conversationId: id, id: 't', title: 'topic', messageIds: ['z'] });
    tx.objectStore('promptTemplates').put(t);
    tx.objectStore('promptTemplates').put({ ...t, id: 'scoped', conversationId: id });
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    legacy.close();
    const { service, db } = await setup(factory);
    expect(db.version).toBe(DATA_VERSION);
    expect(value(await service.getCoverage(id))).toMatchObject({ loadedCount: 2, pendingCount: 2, indexedCount: 0, history: 'start-reached' });
    expect(value(await service.getIndex(id))?.items.map((i) => i.messageId)).toEqual(['z', 'a']);
    expect(value(await service.getIndex(id))).toMatchObject({
      bookmarks: [{ messageId: 'z', note: 'kept', tags: [] }], topics: [{ id: 't', messageIds: ['z'] }],
    });
    expect(value(await service.listBookmarks(id))[0]).toMatchObject({ note: 'kept', tags: [] });
    expect(value(await service.listTopics(id))[0]?.messageIds).toEqual(['z']);
    expect(value(await service.listProfileTemplates())).toEqual([t]);
    expect(value(await service.listTemplates(id)).map((entry) => entry.id)).toEqual(['scoped']);
    service.close();
    const reopened = value(await openDataService());
    try {
      expect(value(await reopened.getCoverage(id))).toMatchObject({ indexedCount: 2, pendingCount: 0 });
      expect(value(await reopened.search({ conversationId: id, limit: 2, text: 'legacy' })).hits.map((h) => h.messageId)).toEqual(['z', 'a']);
    } finally { reopened.close(); }
  });

  it('rolls back a failed upgrade and leaves all v1 stores readable', async () => {
    const factory = new IDBFactory();
    vi.stubGlobal('indexedDB', factory);
    const db = value(await legacyOpen());
    const tx = db.transaction('messages', 'readwrite');
    tx.objectStore('messages').put({ conversationId: 'c', messageId: 'bad', text: 42 });
    await new Promise<void>((resolve) => { tx.oncomplete = () => resolve(); });
    db.close();
    expect(await openDatabase(factory)).toMatchObject({ error: { code: 'STORAGE_FAILED' } });
    const restored = value(await legacyOpen());
    expect(restored.version).toBe(1);
    expect(Array.from(restored.objectStoreNames)).not.toContain('searchDocuments');
    restored.close();
  });

  it('keeps failed documents out of searches and retries only failed or pending work on a new connection', async () => {
    let calls = 0;
    const fixture = await setup(undefined, (msg) => {
      calls++;
      if (msg.messageId === 'bad') throw new Error('test-only analyzer failure');
      return buildDocument(msg);
    });
    const ms = ['good', 'bad', 'waiting'].map((key) => message('A', key, 'find me'));
    value(await fixture.service.applySnapshot(snapshot('A', ms)));
    const partial = value(await fixture.service.runIndexBatch('A', 2));
    expect(partial).toMatchObject({ failedCount: 1, pendingCount: 1, indexedCount: 1, indexState: 'failed' });
    expect(value(await fixture.service.searchFullText({ conversationId: 'A', text: 'find', limit: 5 })).searchedMessageCount).toBe(1);
    expect(value(await fixture.service.getMessageIndexState(ms[1]!))).toBe('failed');
    fixture.service.close();
    let recovered = 0;
    const next = await setup(fixture.factory, (msg) => { recovered++; return buildDocument(msg); });
    value(await next.service.recoverIndexes());
    value(await next.service.retryFailed('A'));
    const complete = value(await next.service.resumeIndex('A'));
    expect([calls, recovered]).toEqual([2, 2]);
    expect(complete).toMatchObject({ indexedCount: 3, pendingCount: 0, failedCount: 0, indexState: 'indexed', history: 'unloaded' });
    expect(value(await next.service.searchFullText({ conversationId: 'A', text: 'find', limit: 5 })).hits).toHaveLength(3);
  });

  it('supports two connections, committed subscriptions and AbortSignal', async () => {
    const a = await setup();
    const b = await setup(a.factory);
    const signal = new AbortController();
    const stream = a.service.watchIndex('A', signal.signal);
    expect((await stream.next()).value).toEqual({ ok: true, value: null });
    const next = stream.next();
    value(await b.service.applySnapshot(snapshot('A', [message('A', '1', 'one')])));
    expect((await next).value).toMatchObject({ ok: true, value: { messageCount: 1 } });
    const busy = stream.next();
    signal.abort();
    expect((await busy).value).toMatchObject({ ok: false, error: { code: 'ABORTED' } });
    expect((await stream.next()).done).toBe(true);
    expect(await b.service.runIndexBatch('A', 1, signal.signal)).toMatchObject({ error: { code: 'ABORTED' } });
  });
});
