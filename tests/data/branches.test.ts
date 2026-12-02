import { IDBObjectStore as FakeStore } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import type { ConversationSnapshot } from '../../src/shared';
import { message, setup, snapshot, value } from './helpers';

const id = 'edited-chat';
const root = message(id, 'shared', 'shared question'), prior = message(id, 'old', 'old branch');
const priorAnswer = { ...message(id, 'old-answer', 'old answer', 'assistant'),
  headings: [{ id: 'section', text: 'Old heading', level: 2 as const }] };
const next = message(id, 'new', 'new branch'), answer = message(id, 'new-answer', 'new answer', 'assistant');
const switchTo = (from: string, to: string, predecessorId?: string | null): NonNullable<ConversationSnapshot['branchSwitch']> =>
  ({ previousMessageId: from, nextMessageId: to, ...(predecessorId === undefined ? {} : { predecessorId }) });

it('switches the indexed suffix atomically, isolates reads and restores saved messages, headings and annotations', async () => {
  const { service, factory } = await setup();
  value(await service.ingestAndIndex(snapshot(id, [root, prior, priorAnswer], 1, { historyStartReached: true })));
  const mark = { ...priorAnswer, headingId: 'section' };
  value(await service.putBookmarkDetails(mark, { note: 'important on this branch', tags: ['kept'] }));
  value(await service.createTopic(id, 'topic', 'Alternatives'));
  value(await service.setMessageTopics(priorAnswer, ['topic']));
  const cursor = value(await service.readMessages({ conversationId: id, limit: 1 })).nextCursor!;
  const edited = snapshot(id, [root, next, answer], 20);
  expect(await service.applySnapshot(edited)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  const proof = { ...edited, branchSwitch: switchTo(prior.messageId, next.messageId, root.messageId) };
  value(await service.ingestAndIndex(proof));
  const current = value(await service.getIndex(id))!;
  expect(current.items.map(m => m.messageId)).toEqual(['shared', 'new', 'new-answer']);
  expect(current.bookmarks).toEqual([]);
  expect(current.topics?.[0]?.messageIds).toEqual([]);
  expect(value(await service.getMessage(priorAnswer))).toBeNull();
  expect(value(await service.search({ conversationId: id, text: 'old', limit: 5 })).hits).toEqual([]);
  const results = value(await service.searchFullText({ conversationId: id, text: 'answer', role: 'assistant', limit: 5 }));
  expect(results.searchedMessageCount).toBe(1);
  expect(results.hits.map(h => h.messageId)).toEqual(['new-answer']);
  expect(value(await service.readMessages({ conversationId: id, limit: 10 })).messages).toEqual([root, next, answer]);
  expect(await service.readMessages({ conversationId: id, limit: 1, cursor })).toMatchObject({ error: { code: 'STALE_CURSOR' } });
  expect(value(await service.getCoverage(id))).toMatchObject({ loadedCount: 3, indexedCount: 3, historyStartReached: true });
  expect(value(await service.ingestAndIndex(proof)).revision).toBe(current.revision);
  value(await service.applySnapshot(snapshot(id, [root, prior, priorAnswer], 10)));
  expect(await service.applySnapshot(snapshot(id, [root, prior, priorAnswer], 21))).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  expect(value(await service.getIndex(id))).toEqual(current);
  service.close();

  const reopened = (await setup(factory)).service;
  const returning = snapshot(id, [prior], 30, { branchSwitch: switchTo('new', 'old', 'shared') });
  expect(await reopened.applySnapshot(returning, AbortSignal.abort())).toMatchObject({ error: { code: 'ABORTED' } });
  expect(value(await reopened.getIndex(id))).toEqual(current);
  value(await reopened.applySnapshot(returning));
  const restored = value(await reopened.getIndex(id))!;
  expect(restored.items.map(m => m.messageId)).toEqual(['shared', 'old', 'old-answer']);
  expect(restored.bookmarks).toMatchObject([{ messageId: 'old-answer', headingId: 'section', note: 'important on this branch', tags: ['kept'] }]);
  expect(restored.topics?.[0]?.messageIds).toEqual(['old-answer']);
  expect(value(await reopened.getMessage(priorAnswer))).toEqual(priorAnswer);
  expect(value(await reopened.search({ conversationId: id, text: 'old', limit: 5 })).hits.map(h => h.messageId)).toEqual(['old', 'old-answer']);
  value(await reopened.applySnapshot(proof));
  expect(value(await reopened.getIndex(id))).toEqual(restored);
});

it('requires a verified predecessor or root when the previous alternative is absent, and keeps virtual windows additive', async () => {
  const { service } = await setup();
  value(await service.ingestAndIndex(snapshot(id, [root, priorAnswer], 1)));
  value(await service.applySnapshot(snapshot(id, [root], 2)));
  const valid = snapshot(id, [next, answer], 4, { branchSwitch: switchTo('old', 'new', 'shared') });
  expect(await service.applySnapshot({ ...valid, branchSwitch: switchTo('old', 'new') })).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  expect(await service.applySnapshot({ ...valid, branchSwitch: switchTo('old', 'absent', 'shared') })).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['shared', 'old-answer']);
  value(await service.ingestAndIndex(valid));
  value(await service.applySnapshot(snapshot(id, [prior], 5, { branchSwitch: switchTo('new', 'old', 'shared') })));
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['shared', 'old', 'old-answer']);
  const realParent = message(id, 'missing-parent', 'Previously uncaptured parent');
  value(await service.applySnapshot(snapshot(id, [realParent, next], 6, { branchSwitch: switchTo('old', 'new', 'missing-parent') })));
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['shared', 'missing-parent', 'new', 'new-answer']);
  const replacement = message(id, 'replacement-root', 'Another root');
  value(await service.applySnapshot(snapshot(id, [replacement], 7, { branchSwitch: switchTo('shared', replacement.messageId, null) })));
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['replacement-root']);
  value(await service.applySnapshot(snapshot(id, [root], 8, { branchSwitch: switchTo(replacement.messageId, 'shared', null) })));
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['shared', 'missing-parent', 'new', 'new-answer']);
});

it('fences already indexed destinations and aborts a detachment before notifying or changing the active order', async () => {
  const { service } = await setup();
  value(await service.ingestAndIndex(snapshot(id, [root, next, answer], 1)));
  value(await service.applySnapshot(snapshot(id, [next], 20, { branchSwitch: switchTo('old', 'new', 'shared') })));
  const selected = value(await service.getIndex(id));
  value(await service.applySnapshot(snapshot(id, [next], 25, { branchSwitch: switchTo('old', 'new', 'shared') })));
  value(await service.applySnapshot(snapshot(id, [prior], 22, { branchSwitch: switchTo('new', 'old', 'shared') })));
  value(await service.applySnapshot(snapshot(id, [prior], 12, { branchSwitch: switchTo('new', 'old', 'shared') })));
  expect(value(await service.getIndex(id))).toEqual(selected);
  const ctrl = new AbortController(), original = FakeStore.prototype.put;
  const spy = vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function (this: typeof FakeStore.prototype, data, key) {
    const operation = original.call(this, data, key);
    if (data.indexState === 'inactive') ctrl.abort();
    return operation;
  });
  try {
    const reverting = snapshot(id, [prior], 30, { branchSwitch: switchTo('new', 'old', 'shared') });
    expect(await service.applySnapshot(reverting, ctrl.signal)).toMatchObject({ error: { code: 'ABORTED' } });
  } finally { spy.mockRestore(); }
  expect(value(await service.getIndex(id))).toEqual(selected);
  expect(value(await service.getMessage(answer))).toEqual(answer);
  expect(value(await service.getCoverage(id))).toMatchObject({ indexedCount: 3, pendingCount: 0 });
});

it('only processes active pending messages and clears cached branches without clearing their annotations', async () => {
  const { service } = await setup();
  value(await service.applySnapshot(snapshot(id, [root, prior, priorAnswer], 1)));
  value(await service.putBookmark(prior, 'old annotation'));
  const switching = snapshot(id, [next], 5, { branchSwitch: switchTo('old', 'new') });
  expect(value(await service.ingestAndIndex(switching))).toMatchObject({ loadedCount: 2, indexedCount: 2, pendingCount: 0 });
  expect(value(await service.getMessageIndexState(prior))).toBeNull();
  expect(value(await service.getDataUsage())).toMatchObject({ messageCount: 4, bookmarkCount: 1 });
  value(await service.applySnapshot(snapshot(id, [prior], 10, { branchSwitch: switchTo('new', 'old') })));
  expect(value(await service.getCoverage(id))).toMatchObject({ loadedCount: 3, indexedCount: 1, pendingCount: 2 });
  value(await service.recoverIndexes());
  expect(value(await service.getCoverage(id))).toMatchObject({ indexedCount: 3, pendingCount: 0 });
  value(await service.clearIndexes(id));
  value(await service.applySnapshot(switching));
  expect(value(await service.getDataUsage())).toMatchObject({ messageCount: 0, bookmarkCount: 1 });
  expect(value(await service.getIndex(id))).toMatchObject({ items: [], bookmarks: [{ messageId: 'old', note: 'old annotation' }] });
  value(await service.ingestAndIndex({ ...switching, observedAt: Date.now() + 1_000 }));
  expect(value(await service.getIndex(id))).toMatchObject({ items: [{ messageId: 'new' }], bookmarks: [] });
  expect(value(await service.getMessage(priorAnswer))).toBeNull();
});
