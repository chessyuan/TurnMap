import { IDBFactory, IDBObjectStore as FakeStore } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import { message, setup, snapshot, value } from './helpers';
import { seedLegacyV3 } from './legacy-v3';

it('clears one index, invalidates cursors, preserves annotations and prevents queued windows from restoring cleared content', async () => {
  const factory = new IDBFactory();
  await seedLegacyV3(factory, 'turnmap');
  const a = await setup(factory), b = await setup(factory);
  const old = snapshot('legacy', [message('legacy', 'reply', 'old', 'assistant'), message('legacy', 'extra', 'another token')], 20);
  value(await a.service.ingestAndIndex(old));
  value(await a.service.ingestAndIndex(snapshot('other', [message('other', 'reply', 'other conversation')])));
  const otherBefore = value(await b.service.getIndex('other'));
  const before = value(await a.service.getIndex('legacy'))!;
  const original = value(await a.service.getCoverage('legacy'));
  expect(value(await a.service.searchConversationTitle('legacy', 'legacy'))).toMatchObject({ conversationId: 'legacy' });
  const cursor = value(await a.service.readMessages({ conversationId: 'legacy', limit: 1 })).nextCursor!;
  const changes = b.service.watchIndex('legacy', new AbortController().signal);
  try {
    await changes.next();
    const pending = changes.next();
    value(await a.service.clearIndexes('legacy'));
    expect((await pending).value).toEqual({ ok: true, value: null });
    expect((await changes.next()).value).toMatchObject({ ok: true, value: { messageCount: 0, historyStartReached: false, items: [],
      bookmarks: before.bookmarks, topics: before.topics } });
  } finally { await changes.return(undefined); }
  const cleared = value(await a.service.getCoverage('legacy'));
  expect(cleared).toMatchObject({ messageCount: 0, indexedCount: 0, pendingCount: 0, failedCount: 0 });
  expect(cleared.generation).not.toBe(original.generation);
  expect(await a.service.readMessages({ conversationId: 'legacy', limit: 1, cursor })).toMatchObject({ error: { code: 'STALE_CURSOR' } });
  expect(value(await a.service.search({ conversationId: 'legacy', text: 'old', limit: 10 })).hits).toEqual([]);
  expect(value(await a.service.searchConversationTitle('legacy', 'legacy'))).toBeNull();
  expect(value(await a.service.applySnapshot(old))).toMatchObject({ revision: cleared.revision, messageCount: 0, historyStartReached: false });
  expect(value(await b.service.deleteMessages('legacy', ['reply'], old.observedAt))).toBe(0);
  expect(value(await a.service.getIndex('other'))).toEqual(otherBefore);
  expect(value(await a.service.listTemplates('legacy'))).toMatchObject([{ title: 'Conversation template' }]);
  expect(value(await a.service.listProfileTemplates())).toMatchObject([{ title: 'Saved before v4' }]);
  const savedHeading = { conversationId: 'legacy', messageId: 'reply', headingId: 'first' };
  value(await b.service.putBookmarkDetails(savedHeading, { note: 'still editable' }));
  expect(await b.service.putBookmarkDetails({ ...savedHeading, headingId: 'missing' }, { note: 'not indexed' })).toMatchObject({ error: { code: 'NOT_FOUND' } });
  value(await a.service.ingestAndIndex({ ...old, observedAt: Date.now() + 1_000 }));
  expect(value(await b.service.getCoverage('legacy')).indexedCount).toBe(2);
  expect(value(await b.service.searchConversationTitle('legacy', 'legacy'))).toMatchObject({ conversationId: 'legacy' });
  expect(value(await b.service.getIndex('legacy'))?.bookmarks).toContainEqual(expect.objectContaining({ ...savedHeading, note: 'still editable' }));
});

it('clears every index together while keeping prompts, bookmarks and settings independent', async () => {
  const a = await setup(), b = await setup(a.factory);
  const current = { conversationId: 'a', messageId: 'm' };
  for (const id of ['a', 'b']) {
    value(await a.service.ingestAndIndex(snapshot(id, [{ ...message(id, 'm', 'indexed text'), headings: [{ id: 'h', text: 'Title', level: 2 }] }])));
    value(await a.service.putBookmark({ ...current, conversationId: id }, 'whole'));
    value(await a.service.putBookmarkDetails({ ...current, conversationId: id, headingId: 'h' }, { note: 'heading' }));
  }
  value(await a.service.updateSettings({ theme: 'dark' }));
  const saved = value(await a.service.saveProfileTemplate({ id: 'p', title: 'Prompt', body: 'Write', category: '', expectedUpdatedAt: null }));
  expect(value(await a.service.listConversations()).map(row => row.conversationId)).toEqual(['a', 'b']);
  expect(await b.service.clearIndexes('absent')).toMatchObject({ error: { code: 'NOT_FOUND' } });
  value(await b.service.clearIndexes(null));
  expect(value(await a.service.getDataUsage())).toMatchObject({ messageCount: 0, bookmarkCount: 4, promptCount: 1 });
  expect(value(await a.service.getSettings()).theme).toBe('dark');
  value(await a.service.resetSettings());
  const stale = snapshot('new', [message('new', 'late', 'queued')], 1, { historyStartReached: true });
  expect(await a.service.applySnapshot(stale)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  expect(value(await b.service.getIndex('new'))).toBeNull();
  const fresh = { ...stale, observedAt: Date.now() + 1_000 };
  value(await a.service.ingestAndIndex(fresh));
  value(await a.service.applySnapshot({ ...stale, messages: [...stale.messages, message('new', 'old', 'queued')] }));
  expect(value(await a.service.getIndex('new'))?.items.map(item => item.messageId)).toEqual(['late']);

  const aIndex = b.service.watchIndex('a', new AbortController().signal), bIndex = a.service.watchIndex('b', new AbortController().signal);
  try {
    await Promise.all([aIndex.next(), bIndex.next()]);
    const pending = Promise.all([aIndex.next(), bIndex.next()]);
    value(await b.service.clearBookmarks());
    for (const result of await pending) expect(result.value).toMatchObject({ ok: true, value: { bookmarks: [] } });
  } finally { await Promise.all([aIndex.return(undefined), bIndex.return(undefined)]); }
  const after = value(await a.service.getIndex('a'));
  value(await a.service.clearBookmarks());
  expect(value(await b.service.getIndex('a'))).toEqual(after);
  const again = await setup(a.factory);
  expect(value(await again.service.getDataUsage())).toMatchObject({ messageCount: 1, bookmarkCount: 0, promptCount: 1 });
  expect(value(await again.service.listProfileTemplates())).toEqual([saved]);
});

it('rolls back a bulk clear interrupted after its first store operation', async () => {
  const { service } = await setup();
  for (const id of ['a', 'b']) value(await service.ingestAndIndex(snapshot(id, [message(id, 'm', 'token')])));
  const ctrl = new AbortController(), original = FakeStore.prototype.clear;
  const spy = vi.spyOn(FakeStore.prototype, 'clear').mockImplementationOnce(function (this: typeof FakeStore.prototype) {
    const op = original.call(this);
    ctrl.abort();
    return op;
  });
  try {
    expect(await service.clearIndexes(null, ctrl.signal)).toMatchObject({ error: { code: 'ABORTED' } });
  } finally { spy.mockRestore(); }
  for (const id of ['a', 'b']) {
    expect(value(await service.getCoverage(id))).toMatchObject({ indexedCount: 1, messageCount: 1 });
    expect(value(await service.search({ conversationId: id, text: 'token', limit: 10 })).hits).toHaveLength(1);
  }
});
