import { IDBObjectStore as FakeStore } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import type { ConversationSnapshot } from '../../src/shared';
import { message, setup, snapshot, value } from './helpers';

const id = 'mixed';
const captured = (keys: string[], at: number, branchSwitch?: ConversationSnapshot['branchSwitch']) =>
  snapshot(id, keys.map(key => message(id, key, 'body ' + key)), at, branchSwitch ? { branchSwitch } : {});
const proof = { previousMessageId: 'old', nextMessageId: 'new-end', verifiedPath: ['head', 'new-root', 'new-end', 'gap', 'new-tail'] };

it('repairs an interleaved legacy cache using only stored bodies and the current DOM, then restores a sparsely observed alternative', async () => {
  const { service, factory } = await setup();
  value(await service.ingestAndIndex(captured(['head', 'new-tail', 'old', 'new-end', 'old-tail'], 1)));
  const kept = { conversationId: id, messageId: 'old-tail' };
  value(await service.putBookmarkDetails(kept, { note: 'keep across edits', tags: ['important'] }));
  value(await service.createTopic(id, 't', 'Topic'));
  value(await service.setMessageTopics(kept, ['t']));
  expect(await service.applySnapshot(captured(['new-end'], 2, { previousMessageId: 'old', nextMessageId: 'new-end' })))
    .toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  const input = captured(['new-end'], 3, proof);
  const selected = value(await service.applySnapshot(input));
  expect(value(await service.readMessages({ conversationId: id, limit: 100 })).messages.map(m => m.messageId))
    .toEqual(['head', 'new-end', 'new-tail']);
  expect(value(await service.getMessage({ conversationId: id, messageId: 'new-root' }))).toBeNull();
  expect(value(await service.getCoverage(id))).toMatchObject({ loadedCount: 3, indexedCount: 3, isComplete: false });
  expect(value(await service.getDataUsage())).toMatchObject({ messageCount: 5, bookmarkCount: 1 });
  expect(value(await service.search({ conversationId: id, text: 'old', limit: 10 })).hits).toEqual([]);
  expect(value(await service.getIndex(id))).toMatchObject({ bookmarks: [], topics: [{ messageIds: [] }] });
  const writes = vi.spyOn(FakeStore.prototype, 'put');
  try {
    expect(value(await service.applySnapshot(input))).toEqual(selected);
    expect(writes).not.toHaveBeenCalled();
  } finally { writes.mockRestore(); }
  value(await service.ingestAndIndex(captured(['new-tail', 'later-turn'], 4)));
  value(await service.ingestAndIndex(captured(['gap'], 5)));
  expect(value(await service.getIndex(id))?.items.map(m => m.messageId)).toEqual(['head', 'new-end', 'gap', 'new-tail', 'later-turn']);
  service.close();
  const next = (await setup(factory)).service;
  value(await next.applySnapshot(captured(['old'], 6, { previousMessageId: 'new-root', nextMessageId: 'old' })));
  expect(value(await next.getIndex(id))).toMatchObject({ items: [{ messageId: 'head' }, { messageId: 'old' }, { messageId: 'old-tail' }],
    bookmarks: [{ ...kept, note: 'keep across edits' }], topics: [{ messageIds: ['old-tail'] }] });
  expect(value(await next.search({ conversationId: id, text: 'old', limit: 5 })).hits.map(m => m.messageId)).toEqual(['old', 'old-tail']);
  expect(await next.applySnapshot(input)).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  value(await next.applySnapshot(captured(['new-root'], 7, { previousMessageId: 'old', nextMessageId: 'new-root' })));
  expect(value(await next.getIndex(id))?.items.map(m => m.messageId)).toEqual(['head', 'new-root', 'new-end', 'gap', 'new-tail', 'later-turn']);
});

it('validates the complete path against the evidence, DOM order and time, and rolls back a partially issued repair', async () => {
  const { service } = await setup();
  value(await service.ingestAndIndex(captured(['head', 'old', 'old-tail', 'new-end'], 10)));
  const before = value(await service.getIndex(id));
  for (const verifiedPath of [['old', 'new-end'], ['head'], ['head', 'new-end', 'new-end'], ['head', '', 'new-end']]) {
    expect(await service.applySnapshot(captured(['new-end'], 20, { ...proof, verifiedPath }))).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  }
  expect(await service.applySnapshot(captured(['new-end', 'head'], 20, proof))).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await service.applySnapshot(captured(['new-end', 'alien'], 20, proof))).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await service.applySnapshot(captured(['new-end'], 20, { ...proof, predecessorId: 'head' }))).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  expect(await service.applySnapshot(captured(['new-end'], 5, proof))).toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
  const ctrl = new AbortController(), put = FakeStore.prototype.put;
  const spy = vi.spyOn(FakeStore.prototype, 'put').mockImplementation(function (this: typeof FakeStore.prototype, data, key) {
    const operation = put.call(this, data, key);
    if (data.indexState === 'inactive') ctrl.abort();
    return operation;
  });
  try {
    expect(await service.applySnapshot(captured(['new-end'], 20, proof), ctrl.signal)).toMatchObject({ error: { code: 'ABORTED' } });
  } finally { spy.mockRestore(); }
  expect(value(await service.getIndex(id))).toEqual(before);
  value(await service.applySnapshot(captured(['new-end'], 20, proof)));
  expect(await service.applySnapshot(captured(['new-end'], 20, { ...proof, verifiedPath: ['new-end'] })))
    .toMatchObject({ error: { code: 'ORDER_CONFLICT' } });
});

it('adds the newly mounted body and uses a second complete path when only a descendant is mounted on the return trip', async () => {
  const { service } = await setup();
  value(await service.ingestAndIndex({ ...captured(['old', 'saved-answer', 'other-tail'], 1), historyStartReached: true }));
  value(await service.putBookmark({ conversationId: id, messageId: 'saved-answer' }, 'old note'));
  const newer = { previousMessageId: 'old', nextMessageId: 'mounted-answer', verifiedPath: ['remote-head', 'unseen', 'mounted-answer', 'other-tail'] };
  value(await service.ingestAndIndex(captured(['mounted-answer'], 2, newer)));
  expect(value(await service.getCoverage(id))).toMatchObject({ historyStartReached: false, loadedCount: 2, indexedCount: 2, isComplete: false });
  expect(value(await service.getDataUsage()).messageCount).toBe(4);
  const previous = { previousMessageId: 'mounted-answer', nextMessageId: 'saved-answer', verifiedPath: ['old', 'saved-answer'] };
  value(await service.applySnapshot(captured(['saved-answer'], 3, previous)));
  expect(value(await service.getIndex(id))).toMatchObject({ items: [{ messageId: 'old' }, { messageId: 'saved-answer' }], bookmarks: [{ note: 'old note' }] });
  expect(value(await service.getCoverage(id))).toMatchObject({ historyStartReached: true, loadedCount: 2, indexedCount: 2, isComplete: true });
});
